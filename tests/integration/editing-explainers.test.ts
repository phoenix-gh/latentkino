import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { StoryboardService, type BRollDraft } from '../../src/features/storyboard/service';
import type { Segment, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const SCRIPT = [
  'Max',
  "I didn't mean to!",
  "【B-roll】讲解：I didn't mean to",
  '【图文：角标｜第 3 集】',
].join('\n');

const EXPLAINER: BRollDraft = {
  marker: {
    index: 0,
    kind: '讲解',
    design: "I didn't mean to",
    key: "讲解：I didn't mean to",
    sourceLine: "I didn't mean to!",
  },
  title: "讲解 · I didn't mean to",
  description: '讲解',
  shots: [{ start: 0, end: 4, text: 'Max 说："It means: I did not do it on purpose."' }],
  seconds: 4,
  ambience: '',
  assetNames: [],
  graphic: { template: 'card', lines: ["I didn't mean to", 'Meaning: I did not do it on purpose'] },
};

/** 把夹具视频改成分镜创作，写入主线分镜段和讲解段，两段都采用一个生成结果。 */
async function setup(f: Fixture) {
  const video = f.db.require<Video>('video', f.video.id);
  f.db.put('video', video.id, { ...video, productionMode: 'storyboard' }, video.revision);
  f.db.put(
    'stage',
    randomUUID(),
    { videoId: video.id, stage: 'script', content: SCRIPT, status: 'confirmed', dependencyIds: [] },
    0,
    video.id,
  );
  f.db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'storyboard',
      content: [
        {
          title: '第 3 场（中）',
          description: '打翻牛奶',
          seconds: 1,
          ambience: '',
          shots: [
            { start: 0, end: 0.5, text: '近景，Max（男童声）说："Oops! I didn\'t mean to!"' },
            { start: 0.5, end: 1, text: 'Mia 叹气' },
          ],
        },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  const board = new StoryboardService(f.db, f.projects, f.assets, {} as any, {} as any, {} as any);
  board.get({ videoId: video.id });
  board.applyBRoll({ videoId: video.id, drafts: [EXPLAINER], markerKeys: [EXPLAINER.marker.key] });
  for (const segment of f.projects.workspace(video.id).segments) {
    const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
    const adopted = await seedResult(f, segment.id, path);
    const current = f.db.require<Segment>('segment', segment.id);
    f.db.put(
      'segment',
      segment.id,
      {
        ...current,
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      current.revision,
    );
  }
  const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
  return { editor, segments: f.projects.workspace(video.id).segments };
}

test('only A-roll segments are laid on V1; sources carry roll, source line and spoken lines', () =>
  withContinuousFixture(async (f) => {
    const { editor, segments } = await setup(f);
    const [main, explainer] = segments;
    const state = editor.get(f.video.id);
    const sourceOf = (segment: Segment) =>
      state.sources.find((source) => source.segmentId === segment.id)!;
    expect(state.document.clips.map((clip) => clip.sourceId)).toEqual([sourceOf(main).id]);
    expect(state.initialClips.map((clip) => clip.sourceId)).toEqual([sourceOf(main).id]);

    expect(sourceOf(explainer).roll).toBe('b-roll');
    expect(sourceOf(explainer).sourceLine).toBe("I didn't mean to!");
    expect(sourceOf(main).roll).toBe('a-roll');
    expect(sourceOf(main).spokenLines).toEqual([
      { text: '近景，Max（男童声）说："Oops! I didn\'t mean to!"', endUs: 500000 },
      { text: 'Mia 叹气', endUs: 1000000 },
    ]);
  }));

test('graphics from the explainer section join the script graphics with an explainer hint', () =>
  withContinuousFixture(async (f) => {
    const { editor } = await setup(f);
    const { assets } = editor.scriptGraphicAssets({ videoId: f.video.id });
    expect(assets.map((asset) => [asset.template, asset.lines.map((line) => line.text)])).toEqual([
      ['corner', ['第 3 集']],
      ['card', ["I didn't mean to", 'Meaning: I did not do it on purpose']],
    ]);
    expect(assets[1].hint).toBe("讲解 · I didn't mean to");
    expect(assets[0].hint).not.toContain('讲解');
  }));

test('only the adopted version of an explainer carries the source line', () =>
  withContinuousFixture(async (f) => {
    const { segments } = await setup(f);
    const explainer = segments[1];
    // 讲解段再生成一个版本，但不采用。
    const extra = await seedResult(
      f,
      explainer.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
    );
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const sources = editor.get(f.video.id).sources;
    const extraSource = sources.find((source) => source.resultId === extra.id)!;
    const adoptedSource = sources.find(
      (source) => source.segmentId === explainer.id && source.resultId !== extra.id,
    )!;
    expect(extraSource.roll).toBe('b-roll');
    expect(extraSource.sourceLine).toBeUndefined();
    expect(adoptedSource.sourceLine).toBe("I didn't mean to!");
  }));

test('B-roll segments do not mark the video track as out of date', () =>
  withContinuousFixture(async (f) => {
    const { editor, segments } = await setup(f);
    const before = editor.get(f.video.id).sourceSignature;
    const explainer = f.db.require<Segment>('segment', segments[1].id);
    f.db.put(
      'segment',
      explainer.id,
      { ...explainer, adoptedResultId: undefined, adoptedSelection: undefined },
      explainer.revision,
    );
    expect(editor.get(f.video.id).sourceSignature).toBe(before);
  }));
