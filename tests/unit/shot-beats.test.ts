import { expect, test } from 'vitest';
import {
  beatsIssue,
  beatsSeconds,
  beatsToTimelineText,
  withTotalSeconds,
  insertBeatAfter,
  moveBeat,
  normalizeBeats,
  removeBeat,
  setBeatEnd,
  setBeatStart,
} from '../../src/features/storyboard/shot-beats';
import type { ShotBeat } from '../../src/features/storyboard/types';

function beat(id: string, start: number, end: number, extra: Partial<ShotBeat> = {}): ShotBeat {
  return { id, start, end, text: id, ...extra };
}

const keyframe = (assetId: string, isFirstFrame = false) => ({
  assetId,
  prompt: { zh: '', en: '' },
  isFirstFrame,
});

const three = () => [beat('a', 0, 2), beat('b', 2, 5), beat('c', 5, 6)];

test('insert, remove and move keep beats contiguous', () => {
  const inserted = insertBeatAfter(three(), 0, () => 'n');
  expect(inserted.map((item) => [item.id, item.start, item.end])).toEqual([
    ['a', 0, 2],
    ['n', 2, 4],
    ['b', 4, 7],
    ['c', 7, 8],
  ]);
  const removed = removeBeat(three(), 1);
  expect(removed.map((item) => [item.id, item.start, item.end])).toEqual([
    ['a', 0, 2],
    ['c', 2, 3],
  ]);
  const moved = moveBeat(three(), 2, 0);
  expect(moved[0]).toMatchObject({ id: 'c', start: 0, end: 1 });
  expect(beatsSeconds(moved)).toBe(6);
});

test('the only beat cannot be removed and inserting before the first beat works', () => {
  expect(removeBeat([beat('a', 0, 3)], 0)).toHaveLength(1);
  const first = insertBeatAfter(three(), -1, () => 'n');
  expect(first[0]).toMatchObject({ id: 'n', start: 0, end: 2 });
  expect(first[1]).toMatchObject({ id: 'a', start: 2, end: 4 });
});

test('changing times keeps neighbours contiguous', () => {
  const longer = setBeatEnd(three(), 0, 3);
  expect(longer.map((item) => [item.start, item.end])).toEqual([
    [0, 3],
    [3, 6],
    [6, 7],
  ]);
  const boundary = setBeatStart(three(), 1, 1);
  expect(boundary.map((item) => [item.start, item.end])).toEqual([
    [0, 1],
    [1, 5],
    [5, 6],
  ]);
});

test('keyframes travel with their beat id', () => {
  const beats = three();
  beats[1] = { ...beats[1], keyframe: keyframe('a2') };
  const moved = moveBeat(beats, 1, 0);
  expect(moved[0].id).toBe('b');
  expect(moved[0].keyframe?.assetId).toBe('a2');
});

test('first-frame flag only survives on the first beat', () => {
  const beats = three();
  beats[0] = { ...beats[0], keyframe: keyframe('k1', true) };
  beats[1] = { ...beats[1], keyframe: keyframe('k2') };
  const moved = moveBeat(beats, 0, 2);
  expect(moved.every((item) => !item.keyframe?.isFirstFrame)).toBe(true);
  const removed = removeBeat(beats, 0);
  expect(removed[0].keyframe).toMatchObject({ assetId: 'k2', isFirstFrame: false });
  const stray = normalizeBeats([
    beat('a', 0, 2),
    beat('b', 2, 4, { keyframe: keyframe('x', true) }),
  ]);
  expect(stray[1].keyframe?.isFirstFrame).toBe(false);
});

test('beatsIssue reports gaps, zero-length beats and total mismatch', () => {
  expect(beatsIssue([], 2)).toContain('至少');
  expect(beatsIssue([beat('a', 0, 2), beat('b', 3, 5)], 5)).toContain('首尾相接');
  expect(beatsIssue([beat('a', 0, 2), beat('b', 2, 2)], 2)).toContain('大于 0 秒');
  expect(beatsIssue([beat('a', 0, 2), beat('b', 2, 5)], 6)).toContain('6');
  expect(beatsIssue([beat('a', 1, 2)], 2)).toContain('0 秒开始');
  expect(beatsIssue([beat('a', 0, 2), beat('b', 2, 5)], 5)).toBeUndefined();
});

test('timeline text has one line per beat', () => {
  const text = beatsToTimelineText(
    [beat('a', 0, 2, { text: '一' }), beat('b', 2, 5, { text: '二' })],
    (value) => value,
  );
  expect(text).toBe('00-02s：一\n02-05s：二');
  expect(beatsToTimelineText([beat('a', 0, 2.5, { text: '@x' })], (value) => value.slice(1))).toBe(
    '00-02.5s：x',
  );
});

test('changing the segment duration moves the end of the last beat', () => {
  const shorter = withTotalSeconds(three(), 5.5);
  expect(shorter.map((item) => [item.start, item.end])).toEqual([
    [0, 2],
    [2, 5],
    [5, 5.5],
  ]);
  // 最后一个镜头至少保留 0.5 秒，总时长随之取到能达到的最小值。
  expect(beatsSeconds(withTotalSeconds(three(), 1))).toBe(5.5);
  expect(beatsSeconds(withTotalSeconds(three(), 9))).toBe(9);
});
