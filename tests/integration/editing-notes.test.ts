import { expect, test } from 'vitest';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import type { ClipAudio } from '../../src/features/editing/subtitle-api-transcriber';
import type { EditClip, EditNote } from '../../src/features/editing/types';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const NOTE: EditNote = {
  id: 'n1',
  kind: '冷开场',
  title: 'Tom 摔倒',
  hint: 'Tom 端着蛋糕摔倒 / Oh no!',
  placement: 'start',
  durationUs: 2_000_000,
  suggestions: [],
};

function noteBlock(id = 'note-clip', outUs = 2_000_000): EditClip {
  return {
    id,
    sourceId: '',
    track: 'video',
    inUs: 0,
    outUs,
    startUs: 0,
    volume: 1,
    note: { kind: '冷开场', title: 'Tom 摔倒', hint: '提示' },
  };
}

async function adoptedClipFixture(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const result = await seedResult(
    f,
    segment.id,
    await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
  );
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      adoptedResultId: result.id,
      adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
}

test('a V1 of only placeholder blocks saves, and notes are kept with the edit', () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const saved = editor.save({ ...doc, clips: [noteBlock()], notes: [NOTE] });
    expect(saved.clips).toHaveLength(1);
    expect(saved.clips[0].note?.title).toBe('Tom 摔倒');
    expect(saved.notes).toEqual([NOTE]);
    const again = editor.get(f.video.id).document;
    expect(again.notes).toEqual([NOTE]);
  }));

test('placeholder blocks must sit on V1 with a sensible length', () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    expect(() =>
      editor.save({ ...doc, videoTrackCount: 2, clips: [{ ...noteBlock(), track: 'video2' }] }),
    ).toThrow(/占位/);
    expect(() => editor.save({ ...doc, clips: [noteBlock('short', 0)] })).toThrow(/占位/);
  }));

test('subtitle recognition skips placeholder blocks but keeps timeline positions', async () =>
  withContinuousFixture(async (f) => {
    await adoptedClipFixture(f);
    const calls: ClipAudio[] = [];
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {}, {
      recognizer: () => ({
        cacheKey: 'local:base.en',
        transcribe: async (input: ClipAudio) => {
          calls.push(input);
          return [{ startMs: 0, endMs: 300, text: 'hello' }];
        },
      }),
    });
    const base = editor.get(f.video.id).document.clips[0];
    const result = await editor.transcribe({
      videoId: f.video.id,
      clips: [noteBlock(), base],
    });
    expect(calls).toHaveLength(1);
    // 真片段在 2 秒的占位块之后，字幕也从 2 秒开始。
    expect(result.subtitles[0].startUs).toBe(2_000_000);
  }));

test('rendering an edit with only placeholder blocks is rejected as empty', () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const saved = editor.save({ ...doc, clips: [noteBlock()] });
    expect(() =>
      editor.render({ videoId: f.video.id, expectedRevision: saved.revision, purpose: 'export' }),
    ).toThrow(/视频片段/);
  }));

test('transitions are saved on V1 clips and validated', () =>
  withContinuousFixture(async (f) => {
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    const flash = { type: 'flash' as const, durationUs: 300_000, sound: 'whoosh' as const };
    const saved = editor.save({
      ...doc,
      clips: [{ ...noteBlock(), transitionOut: flash }],
    });
    expect(saved.clips[0].transitionOut).toEqual(flash);
    expect(() =>
      editor.save({
        ...saved,
        clips: [{ ...noteBlock(), transitionOut: { type: 'flash', durationUs: 1_500_000 } }],
      }),
    ).toThrow(/转场/);
    expect(() =>
      editor.save({
        ...saved,
        clips: [{ ...noteBlock(), transitionOut: { type: 'spin' as any, durationUs: 300_000 } }],
      }),
    ).toThrow();
  }));
