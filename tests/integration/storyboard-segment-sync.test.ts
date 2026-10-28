import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { boardPlanSignature } from '../../src/features/storyboard/plan-source';
import type { BoardShot } from '../../src/features/storyboard/types';
import type { Segment, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function setup(f: Fixture) {
  const video = f.projects.createVideo({ projectId: f.project.id, title: 'Episode', brief: '' });
  const settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} });
  const author = new AuthoringService(f.db, f.projects, settings, {} as any);
  const board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
  const comfy = settings.saveComfyService({
    name: 'Mock',
    baseUrl: 'http://localhost:9999',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(f.db).save({
    name: 'Video',
    serviceId: comfy.id,
    outputType: 'video',
    template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 5,
    modes: ['T2VA', 'I2VA'],
  });
  f.projects.save({ ...f.project, videoWorkflowId: workflow.id });
  author.save({
    videoId: video.id,
    stage: 'storyboard',
    content: [
      { title: 'First', description: 'opens letter', seconds: 4 },
      { title: 'Second', description: 'looks outside', seconds: 3 },
    ],
  });
  const revision = () => f.projects.workspace(video.id).video.revision;
  const shots = () => board.get({ videoId: video.id }).shots;
  const save = (next: BoardShot[]) =>
    board.save({ videoId: video.id, shots: next, expectedRevision: revision() });
  const segments = () => f.projects.workspace(video.id).segments;
  // 读取分镜即同步视频段落。
  shots();
  return { video, author, shots, save, segments };
}

/** 模拟段落已写好提示词并确认。 */
function confirmSegment(f: Fixture, segment: Segment) {
  return f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      prompts: { ...segment.prompts, en: 'Prompt', syncState: 'synced' as const },
      confirmedRevision: segment.revision + 1,
    },
    segment.revision,
  ).data as Segment;
}

test('storyboard segments become video segments without planning, one per storyboard segment', () =>
  withContinuousFixture(async (f) => {
    const { shots, segments } = setup(f);
    const board = shots();
    expect(segments().map((segment) => segment.planSource?.boardShotId)).toEqual(
      board.map((shot) => shot.id),
    );
    expect(segments().map((segment) => segment.plannedSeconds)).toEqual([4, 3]);
  }));

test('reordering and renaming keep prompts and confirmation of every segment', () =>
  withContinuousFixture(async (f) => {
    const { shots, save, segments } = setup(f);
    const [first, second] = segments().map((segment) => confirmSegment(f, segment));
    const [firstShot, secondShot] = shots();
    save([
      { ...secondShot, title: 'Second renamed' },
      { ...firstShot, title: 'First renamed' },
    ]);
    const [movedSecond, movedFirst] = segments();
    expect(movedSecond.id).toBe(second.id);
    expect(movedFirst.id).toBe(first.id);
    expect(movedSecond.title).toBe('Second renamed');
    for (const segment of [movedSecond, movedFirst]) {
      expect(segment.prompts.en).toBe('Prompt');
      expect(segment.confirmedRevision).toBe(segment.revision);
    }
  }));

test('a lengthened storyboard segment stays one segment and is rejected only at generation', () =>
  withContinuousFixture(async (f) => {
    const { shots, save, segments } = setup(f);
    const [firstShot, secondShot] = shots();
    save([{ ...firstShot, seconds: 8 }, secondShot]);
    expect(segments().map((segment) => segment.plannedSeconds)).toEqual([8, 3]);
    expect(segments()[0].prompts.syncState).toBe('synced');
  }));

test('legacy split segments are kept while unchanged and merged once their content changes', () =>
  withContinuousFixture(async (f) => {
    const { video, shots, save, segments } = setup(f);
    const [firstShot, secondShot] = shots();
    const [synced] = segments();
    // 旧版规划把 8 秒的第一段切成两段，并使用 v1 签名。
    const legacySignature = boardPlanSignature(
      f.db.require<BoardShot>('board_shot', firstShot.id),
      f.db.require<Video>('video', video.id),
    );
    const legacyFirst = f.db.put(
      'segment',
      synced.id,
      {
        ...synced,
        title: 'First · 1/2',
        planSource: {
          ...synced.planSource!,
          boardSignature: legacySignature,
          boardSignatureVersion: undefined,
          partCount: 2,
        },
      },
      synced.revision,
    ).data as Segment;
    const { id, revision, createdAt, updatedAt, ...legacyContent } = legacyFirst;
    const legacySecond = f.db.put(
      'segment',
      'legacy-part-2',
      {
        ...legacyContent,
        order: 1,
        title: 'First · 2/2',
        planSource: { ...legacyFirst.planSource!, partIndex: 1 },
      },
      0,
      video.id,
    ).data as Segment;
    shots();
    expect(segments().map((segment) => segment.id)).toEqual([
      legacyFirst.id,
      legacySecond.id,
      segments()[2].id,
    ]);
    expect(segments()[0].planSource?.boardSignatureVersion).toBe(2);

    save([{ ...firstShot, description: 'opens a red letter' }, secondShot]);
    expect(segments().map((segment) => segment.id)).toEqual([legacyFirst.id, segments()[1].id]);
    expect(segments()[0].planSource).toMatchObject({ partIndex: 0, partCount: 1 });
    expect(f.db.require<Segment>('segment', legacySecond.id).active).toBe(false);
  }));

test('segments planned without a storyboard are linked to new storyboard segments unchanged', () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({ projectId: f.project.id, title: 'Legacy', brief: '' });
    const settings = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
    const [placeholder] = f.projects.workspace(video.id).segments;
    // 旧版直接规划：第一个制作镜头被切成两段，第二个镜头一段，均已写好提示词并确认。
    const firstShot = f.projects.newShot(video.id, 0, 'opens letter');
    const secondShot = f.projects.newShot(video.id, 1, 'looks outside');
    const legacy = [
      f.projects.newSegment(video.id, 0, 'Letter · 1/2', 5, 'opens letter', firstShot.id),
      f.projects.newSegment(video.id, 1, 'Letter · 2/2', 3, 'opens letter', firstShot.id),
      f.projects.newSegment(video.id, 2, 'Window', 4, 'looks outside', secondShot.id),
    ].map((segment) => confirmSegment(f, segment));
    f.db.put('segment', placeholder.id, { ...placeholder, active: false }, placeholder.revision);

    const shots = board.get({ videoId: video.id }).shots;
    expect(shots.map((shot) => [shot.title, shot.seconds])).toEqual([
      ['Letter', 8],
      ['Window', 4],
    ]);
    const linked = f.projects.workspace(video.id).segments;
    expect(linked.map((segment) => segment.id)).toEqual(legacy.map((segment) => segment.id));
    expect(linked.map((segment) => segment.planSource?.boardShotId)).toEqual([
      shots[0].id,
      shots[0].id,
      shots[1].id,
    ]);
    for (const segment of linked) {
      expect(segment.prompts.en).toBe('Prompt');
      expect(segment.confirmedRevision).toBe(segment.revision);
    }
    // 再次读取不重复建立分镜段，也不改写段落。
    board.get({ videoId: video.id });
    expect(board.get({ videoId: video.id }).shots).toHaveLength(2);
    expect(f.projects.workspace(video.id).segments).toEqual(linked);
  }));
