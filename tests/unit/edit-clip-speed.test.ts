import { expect, test } from 'vitest';
import {
  clipEndUs,
  clipLengthUs,
  positionedClips,
  programDuration,
  quantizedClips,
  type EditClip,
} from '../../src/features/editing/types';
import { activeClipsAt } from '../../src/features/editing/program-player';
import { placeTranscript } from '../../src/features/editing/subtitles';
import { tempoFilters } from '../../src/features/editing/service';

function clip(values: Partial<EditClip>): EditClip {
  return {
    id: 'a',
    sourceId: 's',
    track: 'video',
    inUs: 0,
    outUs: 2_000_000,
    startUs: 0,
    volume: 1,
    ...values,
  };
}

test('a clip occupies its source range divided by its speed on the timeline', () => {
  expect(clipLengthUs(clip({}))).toBe(2_000_000);
  expect(clipLengthUs(clip({ speed: 2 }))).toBe(1_000_000);
  expect(clipLengthUs(clip({ speed: 0.5 }))).toBe(4_000_000);
  expect(clipEndUs(clip({ startUs: 500_000, speed: 4 }))).toBe(1_000_000);
});

test('V1 clips after a sped-up clip move up, and the program gets shorter', () => {
  const clips = [clip({ id: 'a', speed: 2 }), clip({ id: 'b' })];
  expect(positionedClips(clips)[1].startUs).toBe(1_000_000);
  expect(programDuration(clips)).toBe(3_000_000);
});

test('the preview plays the source at the clip speed', () => {
  const clips = [clip({ id: 'a', inUs: 1_000_000, outUs: 3_000_000, speed: 2 }), clip({ id: 'b' })];
  // 时间轴 0.5 秒 = 素材入点后 1 秒。
  expect(activeClipsAt(clips, 500_000).video?.sourceUs).toBe(2_000_000);
  // 时间轴 1 秒已经是下一个片段。
  expect(activeClipsAt(clips, 1_000_000).video?.clip.id).toBe('b');
});

test('quantizing keeps the timeline length on whole output frames and converts back to the source', () => {
  const [quantized] = quantizedClips([clip({ inUs: 0, outUs: 1_010_000, speed: 2 })], 24, [
    { id: 's', durationUs: 10_000_000 },
  ]);
  // 时间轴约 0.505 秒，取整到 12 帧 = 0.5 秒，素材出点 = 1 秒。
  expect(quantized.outUs).toBe(1_000_000);
  expect(clipLengthUs(quantized)).toBe(500_000);
});

test('slow motion cannot run past the end of the source', () => {
  const [quantized] = quantizedClips([clip({ inUs: 0, outUs: 2_000_000, speed: 0.5 })], 24, [
    { id: 's', durationUs: 1_500_000 },
  ]);
  expect(quantized.outUs).toBeLessThanOrEqual(1_500_000);
});

test('atempo filters are chained to stay within 0.5–2 per filter', () => {
  expect(tempoFilters(1)).toBe('');
  expect(tempoFilters(1.5)).toBe(',atempo=1.5');
  expect(tempoFilters(4)).toBe(',atempo=2,atempo=2');
  expect(tempoFilters(0.25)).toBe(',atempo=0.5,atempo=0.5');
  expect(tempoFilters(3)).toBe(',atempo=2,atempo=1.5');
});

test('recognised speech on a sped-up clip is placed at timeline time', () => {
  const placed = placeTranscript({ startUs: 1_000_000, inUs: 0, outUs: 2_000_000, speed: 2 }, [
    { startMs: 200, endMs: 1_000, text: 'hello' },
  ]);
  expect(placed[0]).toMatchObject({ startUs: 1_100_000, endUs: 1_500_000 });
});
