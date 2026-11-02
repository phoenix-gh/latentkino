/**
 * 分镜段时间线编辑：动作说明文字与镜头列表互相转换，改时间、排序、增删镜头时自动重排。
 */
import { expect, test } from 'vitest';
import {
  insertShotAfter,
  moveShot,
  parseTimeline,
  removeShot,
  serializeTimeline,
  setShotEnd,
  setShotStart,
  timelineSeconds,
} from '../../src/features/storyboard/shot-timeline';

const TEXT = [
  '00-02.5s：中景固定，栗栗捧起松果。',
  '02.5-04.5s：全景，浣熊扑出。',
  '续写的一行',
  '04.5-05.5s：栗栗特写。',
  '音效：叮、沙沙',
  '剪辑保留：00.5-05.5s',
  '衔接：接下一段左侧入画',
].join('\n');

const times = (text: string) =>
  parseTimeline(text, 0).shots.map((shot) => [shot.start, shot.end]);

test('解析出镜头和段落级的音效、剪辑保留、衔接，写回后文字不变', () => {
  const timeline = parseTimeline(TEXT, 5.5);
  expect(timeline.shots.map((shot) => shot.text)).toEqual([
    '中景固定，栗栗捧起松果。',
    '全景，浣熊扑出。\n续写的一行',
    '栗栗特写。',
  ]);
  expect(timeline).toMatchObject({
    sfx: '叮、沙沙',
    keep: '00.5-05.5s',
    transition: '接下一段左侧入画',
  });
  expect(serializeTimeline(timeline)).toBe(TEXT);
  expect(timelineSeconds(timeline)).toBe(5.5);
});

test('没有时间行的旧内容整段放进一个从 0 到总时长的镜头；首个镜头前的说明并入第一个镜头', () => {
  expect(parseTimeline('栗栗向右跑', 6).shots).toMatchObject([
    { start: 0, end: 6, text: '栗栗向右跑' },
  ]);
  expect(parseTimeline('', 4).shots).toMatchObject([{ start: 0, end: 4, text: '' }]);
  expect(parseTimeline('整体说明\n00-02s：跑', 2).shots[0].text).toBe('整体说明\n跑');
});

test('改结束时间：后面的镜头保持时长顺延，剪辑保留的结束时间跟着变', () => {
  const next = setShotEnd(parseTimeline(TEXT, 5.5), 0, 3);
  const text = serializeTimeline(next);
  expect(times(text)).toEqual([
    [0, 3],
    [3, 5],
    [5, 6],
  ]);
  expect(next.keep).toBe('00.5-06s');
  expect(timelineSeconds(next)).toBe(6);
});

test('改开始时间只移动和上一个镜头的分界线，第一个镜头固定从 0 开始', () => {
  const next = setShotStart(parseTimeline(TEXT, 5.5), 1, 2);
  expect(next.shots.map((shot) => [shot.start, shot.end])).toEqual([
    [0, 2],
    [2, 4.5],
    [4.5, 5.5],
  ]);
  expect(setShotStart(parseTimeline(TEXT, 5.5), 0, 1).shots[0].start).toBe(0);
  // 分界线不能越过任一侧镜头，至少各留 0.5 秒。
  expect(setShotStart(parseTimeline(TEXT, 5.5), 1, 9).shots[1]).toMatchObject({
    start: 4,
    end: 4.5,
  });
});

test('拖动排序后按新顺序重排时间，每个镜头保持自己的时长', () => {
  const next = moveShot(parseTimeline(TEXT, 5.5), 2, 0);
  expect(next.shots.map((shot) => [shot.text.slice(0, 4), shot.start, shot.end])).toEqual([
    ['栗栗特写', 0, 1],
    ['中景固定', 1, 3.5],
    ['全景，浣', 3.5, 5.5],
  ]);
  expect(next.keep).toBe('00.5-05.5s');
});

test('插入新镜头默认 2 秒、后面顺延；删除后后面前移；只剩一个镜头时不能删除', () => {
  const inserted = insertShotAfter(parseTimeline(TEXT, 5.5), 0);
  expect(inserted.shots.map((shot) => [shot.start, shot.end, shot.text])).toEqual([
    [0, 2.5, '中景固定，栗栗捧起松果。'],
    [2.5, 4.5, ''],
    [4.5, 6.5, '全景，浣熊扑出。\n续写的一行'],
    [6.5, 7.5, '栗栗特写。'],
  ]);
  expect(inserted.keep).toBe('00.5-07.5s');
  const removed = removeShot(parseTimeline(TEXT, 5.5), 1);
  expect(removed.shots.map((shot) => [shot.start, shot.end])).toEqual([
    [0, 2.5],
    [2.5, 3.5],
  ]);
  expect(removed.keep).toBe('00.5-03.5s');
  const single = parseTimeline('00-03s：跑', 3);
  expect(removeShot(single, 0)).toBe(single);
});
