import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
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
    const lengthened = firstShot.shots.map((beat) => ({ ...beat, end: 8 }));
    save([{ ...firstShot, shots: lengthened, seconds: 8 }, secondShot]);
    expect(segments().map((segment) => segment.plannedSeconds)).toEqual([8, 3]);
    expect(segments()[0].prompts.syncState).toBe('synced');
  }));
