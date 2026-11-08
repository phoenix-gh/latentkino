import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { StoryboardService, type BRollDraft } from '../../src/features/storyboard/service';
import type { BoardShot } from '../../src/features/storyboard/types';
import type { BRollMarker } from '../../src/features/b-roll/markers';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const SORRY: BRollMarker = {
  index: 0,
  kind: '讲解',
  design: "I didn't mean to",
  key: "讲解：I didn't mean to",
  scene: '第 3 场',
  sourceLine: "I didn't mean to!",
};
const SWING: BRollMarker = { index: 1, kind: '空镜', design: '秋千', key: '空镜：秋千' };

function draft(
  marker: BRollMarker,
  text = 'Max 对镜头说："It means: not on purpose."',
): BRollDraft {
  return {
    marker,
    title: `${marker.kind} · ${marker.design}`,
    description: '讲解',
    shots: [{ start: 0, end: 4, text }],
    seconds: 4,
    ambience: '',
    assetNames: [],
    ...(marker.kind === '讲解'
      ? { graphic: { template: 'card' as const, lines: ["I didn't mean to"] } }
      : {}),
  };
}

function setup(f: Fixture) {
  const video = f.projects.createVideo({ projectId: f.project.id, title: 'Episode', brief: '' });
  const settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} });
  const author = new AuthoringService(f.db, f.projects, settings, {} as any);
  const board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
  author.save({
    videoId: video.id,
    stage: 'storyboard',
    content: [{ title: '第 3 场', description: '打翻牛奶', seconds: 4 }],
  });
  const shots = () => board.get({ videoId: video.id }).shots;
  const segments = () => f.projects.workspace(video.id).segments;
  const apply = (drafts: BRollDraft[], markerKeys = drafts.map((item) => item.marker.key)) =>
    board.applyBRoll({ videoId: video.id, drafts, markerKeys });
  const saveShots = (next: BoardShot[]) =>
    board.save({
      videoId: video.id,
      shots: next,
      expectedRevision: f.projects.workspace(video.id).video.revision,
    });
  shots();
  return { video, author, shots, segments, apply, saveShots };
}

const bRollShots = (shots: BoardShot[]) => shots.filter((shot) => shot.bRollKey);

test('drafts become B-roll storyboard segments after the main story', () =>
  withContinuousFixture(async (f) => {
    const { shots, segments, apply } = setup(f);
    apply([draft(SORRY), draft(SWING)]);
    const all = shots();
    expect(all.map((shot) => shot.title)).toEqual([
      '第 3 场',
      "讲解 · I didn't mean to",
      '空镜 · 秋千',
    ]);
    const [sorry, swing] = bRollShots(all);
    expect(sorry.roll).toBe('b-roll');
    expect(sorry.bRollKey).toBe(SORRY.key);
    expect(sorry.sourceLine).toBe("I didn't mean to!");
    expect(sorry.graphic).toEqual({ template: 'card', lines: ["I didn't mean to"] });
    expect(swing.sourceLine).toBeUndefined();
    expect(segments().map((segment) => segment.planSource?.boardShotId)).toEqual(
      all.map((shot) => shot.id),
    );
  }));

test('applying again keeps ids and unchanged shots; removed markers retire, undrafted ones stay', () =>
  withContinuousFixture(async (f) => {
    const { shots, apply } = setup(f);
    apply([draft(SORRY), draft(SWING)]);
    const [sorry, swing] = bRollShots(shots());
    apply([draft(SORRY)], [SORRY.key, SWING.key]);
    const again = bRollShots(shots());
    expect(again.map((shot) => shot.id)).toEqual([sorry.id, swing.id]);
    expect(again[0].shots[0].id).toBe(sorry.shots[0].id);

    apply([draft(SORRY)], [SORRY.key]);
    expect(bRollShots(shots()).map((shot) => shot.id)).toEqual([sorry.id]);
    expect(f.db.require<BoardShot>('board_shot', swing.id).active).toBe(false);
  }));

test('a source line edited by the user survives regeneration', () =>
  withContinuousFixture(async (f) => {
    const { shots, apply, saveShots } = setup(f);
    apply([draft(SORRY)]);
    saveShots(shots().map((shot) => (shot.bRollKey ? { ...shot, sourceLine: 'Oops!' } : shot)));
    expect(bRollShots(shots())[0].sourceLine).toBe('Oops!');
    apply([draft(SORRY, 'Max 说："New take."')]);
    expect(bRollShots(shots())[0].sourceLine).toBe('Oops!');
  }));

test('replanning the main storyboard keeps B-roll segments active and after the story', () =>
  withContinuousFixture(async (f) => {
    const { video, author, shots, apply } = setup(f);
    apply([draft(SORRY), draft(SWING)]);
    const before = bRollShots(shots()).map((shot) => shot.id);
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [
        { title: '第 1 场', description: '开场', seconds: 4 },
        { title: '第 2 场', description: '出门', seconds: 4 },
      ],
    });
    const all = shots();
    expect(all.map((shot) => shot.title)).toEqual([
      '第 1 场',
      '第 2 场',
      "讲解 · I didn't mean to",
      '空镜 · 秋千',
    ]);
    expect(bRollShots(all).map((shot) => shot.id)).toEqual(before);
  }));

test('any storyboard segment can be switched to B-roll with a source line by saving it', () =>
  withContinuousFixture(async (f) => {
    const { shots, saveShots } = setup(f);
    const [main] = shots();
    saveShots([{ ...main, roll: 'b-roll', sourceLine: 'Hello!' }]);
    expect(shots()[0].roll).toBe('b-roll');
    expect(shots()[0].sourceLine).toBe('Hello!');
  }));

test('a source line cleared by the user stays empty after regeneration', () =>
  withContinuousFixture(async (f) => {
    const { shots, apply, saveShots } = setup(f);
    apply([draft(SORRY)]);
    saveShots(shots().map((shot) => (shot.bRollKey ? { ...shot, sourceLine: '' } : shot)));
    apply([draft(SORRY, 'Max 说："New take."')]);
    expect(bRollShots(shots())[0].sourceLine ?? '').toBe('');
  }));
