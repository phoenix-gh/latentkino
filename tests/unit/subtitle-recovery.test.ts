import { expect, test } from 'vitest';
import { transcribeWithRecovery } from '../../src/features/editing/subtitle-recovery';

test('整段已有台词时不额外拆段识别', async () => {
  const calls: number[][] = [];
  const cues = [{ startMs: 100, endMs: 900, text: 'Hello!' }];
  expect(
    await transcribeWithRecovery(14000, async (start, end) => {
      calls.push([start, end]);
      return cues;
    }),
  ).toEqual(cues);
  expect(calls).toEqual([[0, 14000]]);
});

test('空结果拆成重叠窗口重试，时间加回窗口偏移并合并重复台词', async () => {
  const calls: number[][] = [];
  const result = await transcribeWithRecovery(14000, async (start, end) => {
    calls.push([start, end]);
    if (end - start > 6000 || start === 0) return [];
    if (start === 5000)
      return [
        { startMs: 4000, endMs: 4800, text: 'Wow!' },
        { startMs: 5200, endMs: 6000, text: 'Our living room' },
      ];
    return [{ startMs: 200, endMs: 5000, text: 'Our living room is a huge mess.' }];
  });
  expect(calls).toEqual([
    [0, 14000],
    [0, 6000],
    [5000, 11000],
    [10000, 14000],
  ]);
  expect(result).toEqual([
    { startMs: 9000, endMs: 9800, text: 'Wow!' },
    { startMs: 10200, endMs: 14000, text: 'Our living room is a huge mess.' },
  ]);
});

test('同一句在不同时刻说两次时都保留，短片段空结果不做相同范围重试', async () => {
  const result = await transcribeWithRecovery(12000, async (start, end) => {
    if (end - start > 6000) return [];
    return [{ startMs: 0, endMs: 500, text: 'Hi!' }];
  });
  expect(result.map((cue) => cue.startMs)).toEqual([0, 5000, 10000]);
  let calls = 0;
  expect(
    await transcribeWithRecovery(2000, async () => {
      calls++;
      return [];
    }),
  ).toEqual([]);
  expect(calls).toBe(1);
});
