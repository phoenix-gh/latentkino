import { describe, expect, test } from 'vitest';
import { insertBRoll, speechMatches } from '../../src/features/editing/b-roll-placement';
import type { EditClip, EditSource } from '../../src/features/editing/types';

const FPS = 24;

function source(id: string, patch: Partial<EditSource> = {}): EditSource {
  return {
    id,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    videoId: 'v',
    fileId: `file-${id}`,
    title: id,
    kind: 'video',
    durationUs: 10_000_000,
    hasAudio: true,
    defaultInUs: 0,
    defaultOutUs: 10_000_000,
    ...patch,
  } as EditSource;
}

function clip(id: string, sourceId: string, inUs: number, outUs: number): EditClip {
  return { id, sourceId, track: 'video', inUs, outUs, startUs: 0, volume: 1 };
}

const main = source('main', {
  roll: 'a-roll',
  spokenLines: [
    { text: '近景，Max（男童声）说："Oops! I didn\'t mean to!"', endUs: 4_500_000 },
    { text: 'Mia 说："Hurry up!"', endUs: 7_000_000 },
    { text: 'Mia 叹气', endUs: 10_000_000 },
  ],
});
const explainA = source('explain-a', {
  title: '讲解 · I didn’t mean to',
  roll: 'b-roll',
  sourceLine: "I didn't mean to!",
  durationUs: 3_000_000,
  defaultOutUs: 3_000_000,
});
const explainB = source('explain-b', {
  title: '讲解 · Hurry up',
  roll: 'b-roll',
  sourceLine: 'Hurry up!',
  durationUs: 2_000_000,
  defaultOutUs: 2_000_000,
});

const shape = (clips: EditClip[]) =>
  clips
    .filter((item) => item.track === 'video')
    .map((item) => [item.sourceId, item.inUs, item.outUs, item.startUs]);

describe('speechMatches', () => {
  test('ignores case, punctuation and apostrophes', () => {
    expect(speechMatches("I didn't mean to!", 'Oops, I didnt MEAN to.')).toBe(true);
    expect(speechMatches("I didn't mean to!", 'Mia 叹气')).toBe(false);
  });
});

describe('insertBRoll', () => {
  test('without subtitles it cuts at the end of the storyboard shot quoting the line', () => {
    const result = insertBRoll({
      clips: [clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainA],
      subtitles: [],
      fps: FPS,
    });
    expect(shape(result.clips)).toEqual([
      ['main', 0, 4_500_000, 0],
      ['explain-a', 0, 3_000_000, 4_500_000],
      ['main', 4_500_000, 10_000_000, 7_500_000],
    ]);
    expect(result.placed).toEqual([explainA.title]);
    expect(result.unplaced).toEqual([]);
  });

  test('a matching subtitle wins over the storyboard time', () => {
    const result = insertBRoll({
      clips: [clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainA],
      subtitles: [
        { id: 's', startUs: 4_000_000, endUs: 5_250_000, text: "Oops! I didn't mean to!" },
      ],
      fps: FPS,
    });
    expect(shape(result.clips)[0]).toEqual(['main', 0, 5_250_000, 0]);
  });

  test('subtitles over B-roll clips already on V1 are ignored', () => {
    const result = insertBRoll({
      clips: [clip('b0', 'explain-b', 0, 2_000_000), clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainA, explainB],
      subtitles: [{ id: 's', startUs: 500_000, endUs: 1_000_000, text: "I didn't mean to" }],
      fps: FPS,
    });
    // 字幕落在讲解片段里，不采用；按分镜时刻在主线 4.5 秒处切开（时间轴上 6.5 秒）。
    expect(shape(result.clips)).toEqual([
      ['explain-b', 0, 2_000_000, 0],
      ['main', 0, 4_500_000, 2_000_000],
      ['explain-a', 0, 3_000_000, 6_500_000],
      ['main', 4_500_000, 10_000_000, 9_500_000],
    ]);
  });

  test('two explainers in one clip are inserted in time order', () => {
    const result = insertBRoll({
      clips: [clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainB, explainA],
      subtitles: [],
      fps: FPS,
    });
    expect(shape(result.clips).map((row) => row.slice(0, 3))).toEqual([
      ['main', 0, 4_500_000],
      ['explain-a', 0, 3_000_000],
      ['main', 4_500_000, 7_000_000],
      ['explain-b', 0, 2_000_000],
      ['main', 7_000_000, 10_000_000],
    ]);
  });

  test('a cut point outside the trimmed range is unplaced and V1 stays as it was', () => {
    const clips = [clip('c1', 'main', 5_000_000, 10_000_000)];
    const result = insertBRoll({ clips, sources: [main, explainA], subtitles: [], fps: FPS });
    expect(shape(result.clips)).toEqual([['main', 5_000_000, 10_000_000, 0]]);
    expect(result.unplaced).toEqual([explainA.title]);
    expect(result.placed).toEqual([]);
  });

  test('a cut at the very end of a clip inserts after it without splitting', () => {
    const clips = [clip('c1', 'main', 0, 4_500_000), clip('c2', 'main', 6_000_000, 8_000_000)];
    const result = insertBRoll({ clips, sources: [main, explainA], subtitles: [], fps: FPS });
    expect(shape(result.clips).map((row) => row[0])).toEqual(['main', 'explain-a', 'main']);
  });

  test('B-roll without a source line or already on V1 is skipped silently', () => {
    const manual = source('manual', { roll: 'b-roll' });
    const result = insertBRoll({
      clips: [clip('c1', 'main', 0, 10_000_000), clip('c2', 'explain-a', 0, 3_000_000)],
      sources: [main, explainA, manual],
      subtitles: [],
      fps: FPS,
    });
    expect(result.placed).toEqual([]);
    expect(result.unplaced).toEqual([]);
    expect(shape(result.clips).map((row) => row[0])).toEqual(['main', 'explain-a']);
  });

  test('cut points snap to output frames', () => {
    const odd = source('odd', {
      roll: 'a-roll',
      spokenLines: [{ text: "I didn't mean to", endUs: 4_510_000 }],
    });
    const result = insertBRoll({
      clips: [clip('c1', 'odd', 0, 10_000_000)],
      sources: [odd, explainA],
      subtitles: [],
      fps: FPS,
    });
    // 4.51 秒对齐到第 108 帧 = 4.5 秒。
    expect(shape(result.clips)[0]).toEqual(['odd', 0, 4_500_000, 0]);
  });
});

describe('insertBRoll review fixes', () => {
  test('another version of the same explainer segment already on a video track is not inserted again', () => {
    const adopted = { ...explainA, segmentId: 'seg-a' };
    const otherVersion = source('explain-a-v1', { roll: 'b-roll', segmentId: 'seg-a' });
    const result = insertBRoll({
      clips: [
        clip('c1', 'main', 0, 10_000_000),
        { ...clip('o', otherVersion.id, 0, 1_000_000), track: 'video2' },
      ],
      sources: [main, adopted, otherVersion],
      subtitles: [],
      fps: FPS,
    });
    expect(result.placed).toEqual([]);
    expect(result.unplaced).toEqual([]);
  });

  test('subtitles, graphics and other tracks after the cut move later by the inserted length', () => {
    const result = insertBRoll({
      clips: [
        clip('c1', 'main', 0, 10_000_000),
        { ...clip('m', 'music', 0, 10_000_000), track: 'music', startUs: 0 },
        { ...clip('s', 'sfx', 0, 500_000), track: 'sfx', startUs: 6_000_000 },
      ],
      sources: [main, explainA],
      subtitles: [
        { id: 'before', startUs: 4_000_000, endUs: 4_500_000, text: "I didn't mean to!" },
        { id: 'after', startUs: 6_000_000, endUs: 7_000_000, text: 'Hurry up!' },
      ],
      graphics: [
        { id: 'g1', startUs: 5_000_000, endUs: 8_000_000, lines: [] } as any,
        { id: 'g0', startUs: 0, endUs: 10_000_000, lines: [] } as any,
      ],
      fps: FPS,
    });
    // 切点 4.5 秒，插入 3 秒讲解：之后开始的字幕、图文和音效都晚 3 秒；横跨切点的保持不动。
    expect(result.subtitles.map((item) => [item.id, item.startUs, item.endUs])).toEqual([
      ['before', 4_000_000, 4_500_000],
      ['after', 9_000_000, 10_000_000],
    ]);
    expect(result.graphics.map((item) => [item.id, item.startUs, item.endUs])).toEqual([
      ['g1', 8_000_000, 11_000_000],
      ['g0', 0, 10_000_000],
    ]);
    const sfx = result.clips.find((item) => item.track === 'sfx')!;
    const music = result.clips.find((item) => item.track === 'music')!;
    expect(sfx.startUs).toBe(9_000_000);
    expect(music.startUs).toBe(0);
  });

  test('the best matching subtitle wins over an earlier partial match', () => {
    const result = insertBRoll({
      clips: [clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainA],
      subtitles: [
        { id: 'loose', startUs: 1_000_000, endUs: 2_000_000, text: 'I mean, to be honest' },
        { id: 'exact', startUs: 5_000_000, endUs: 6_000_000, text: "Oops! I didn't mean to!" },
      ],
      fps: FPS,
    });
    expect(shape(result.clips)[0]).toEqual(['main', 0, 6_000_000, 0]);
  });

  test('short lines need every word', () => {
    expect(speechMatches("I didn't mean to!", 'I mean, to be honest')).toBe(false);
    expect(speechMatches("Let's go home!", "Let's go to the park")).toBe(false);
    expect(
      speechMatches('Could you pass me the salt please?', 'Could you pass the salt please'),
    ).toBe(true);
  });
});

describe('insertBRoll with placeholder blocks', () => {
  test('a placeholder block is not taken as main footage', () => {
    const placeholder: EditClip = {
      ...clip('note', '', 0, 10_000_000),
      note: { kind: '冷开场', title: '摔倒', hint: '' },
    };
    const result = insertBRoll({
      clips: [placeholder, clip('c1', 'main', 0, 10_000_000)],
      sources: [main, explainA],
      subtitles: [{ id: 's', startUs: 4_000_000, endUs: 4_500_000, text: "I didn't mean to!" }],
      fps: FPS,
    });
    // 字幕落在占位块里，不采用；按分镜时刻在主线 4.5 秒处切开（时间轴 14.5 秒）。
    expect(shape(result.clips).map((row) => row[0])).toEqual(['', 'main', 'explain-a', 'main']);
    expect(shape(result.clips)[2][3]).toBe(14_500_000);
  });
});
