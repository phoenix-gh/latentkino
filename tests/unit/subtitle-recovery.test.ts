import { expect, test } from 'vitest';
import {
  findActiveAudioIslands,
  hasSpeechInRange,
  type AudioSpeechFrame,
} from '../../src/features/editing/speech-regions';
import {
  findUncoveredGaps,
  mergeRecoveredCues,
  transcribeWithRecovery,
} from '../../src/features/editing/subtitle-recovery';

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

test('findUncoveredGaps 找出长空隙并给相邻已有字幕留 200ms 安全边距', () => {
  const gaps = findUncoveredGaps(
    [
      { startMs: 288, endMs: 3360, text: 'Okay blow on it' },
      { startMs: 9840, endMs: 12250, text: 'Oops too hard' },
    ],
    12250,
  );
  expect(gaps).toEqual([{ startMs: 3560, endMs: 9640 }]);

  // 片头与片尾的长空隙不缩边，只给贴近已有台词的一侧留边距。
  expect(findUncoveredGaps([{ startMs: 3000, endMs: 5000, text: 'Mid' }], 9000)).toEqual([
    { startMs: 0, endMs: 2800 },
    { startMs: 5200, endMs: 9000 },
  ]);
});

test('mergeRecoveredCues 插入漏检台词，跳过过短、重叠或贴边重复的句子', () => {
  const existing = [
    { startMs: 288, endMs: 3360, text: 'Okay blow on it' },
    { startMs: 9840, endMs: 12250, text: 'Oops too hard' },
  ];
  expect(
    mergeRecoveredCues(existing, [
      { startMs: 7614, endMs: 8474, text: 'Not that hard.' },
      { startMs: 9650, endMs: 9780, text: 'Too short' },
      { startMs: 9500, endMs: 9900, text: 'Overlaps next' },
      { startMs: 9400, endMs: 9700, text: 'Oops!' },
    ]),
  ).toEqual([
    { startMs: 288, endMs: 3360, text: 'Okay blow on it' },
    { startMs: 7614, endMs: 8474, text: 'Not that hard.' },
    { startMs: 9840, endMs: 12250, text: 'Oops too hard' },
  ]);
});

test('findActiveAudioIslands 按静音拆分活跃段、合并句内短停顿、切分过长底噪，且 hasSpeechInRange 不越界', () => {
  const buildFrames = (
    durationMs: number,
    active: { from: number; to: number; rms: number; probability?: number }[],
  ): AudioSpeechFrame[] => {
    const frames: AudioSpeechFrame[] = [];
    for (let startMs = 0; startMs < durationMs; startMs += 32) {
      const endMs = Math.min(durationMs, startMs + 32);
      const hit = active.find((item) => endMs > item.from && startMs < item.to);
      frames.push({
        startMs,
        endMs,
        rms: hit?.rms ?? 0.001,
        probability: hit?.probability ?? 0.01,
      });
    }
    return frames;
  };

  // 吹气段与笑声+台词段之间有 1.5s 静音，应拆成两段；句内 400ms 停顿保持同一段。
  const splitFrames = buildFrames(10000, [
    { from: 3600, to: 4600, rms: 0.05 },
    { from: 6100, to: 7000, rms: 0.06 },
    { from: 7400, to: 8600, rms: 0.07 },
  ]);
  const islands = findActiveAudioIslands(splitFrames, 3560, 9640);
  expect(islands).toHaveLength(2);
  expect(islands[0].endMs).toBeLessThan(5000);
  expect(islands[1].startMs).toBeGreaterThan(5800);
  expect(islands[1].endMs).toBeGreaterThan(8500);

  // 超过 8 秒的连续底噪空隙按 6 秒重叠窗切开。
  const noisyFrames = buildFrames(12000, [{ from: 0, to: 11000, rms: 0.05 }]);
  expect(findActiveAudioIslands(noisyFrames, 0, 11000)).toEqual([
    { startMs: 0, endMs: 6000 },
    { startMs: 5000, endMs: 11000 },
  ]);

  // 严格区间检查：11232ms 的下一句人声不能算到 9780–11180ms 吹气段头上。
  const boundaryFrames = buildFrames(12000, [
    { from: 9700, to: 11180, rms: 0.04, probability: 0.32 },
    { from: 11232, to: 12000, rms: 0.08, probability: 0.98 },
  ]);
  expect(hasSpeechInRange(boundaryFrames, 9780, 11180)).toBe(false);
  expect(hasSpeechInRange(boundaryFrames, 11232, 11800)).toBe(true);
});
