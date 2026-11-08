import { describe, expect, test } from 'vitest';
import {
  activeClipsAt,
  nextClipAfter,
  visibleVideoTrack,
} from '../../src/features/editing/program-player';
import { programDuration, type EditClip } from '../../src/features/editing/types';

function makeClip(id: string, track: EditClip['track'], patch: Partial<EditClip> = {}): EditClip {
  return {
    id,
    sourceId: `source-${id}`,
    track,
    inUs: 0,
    outUs: 1_000_000,
    startUs: 0,
    volume: 1,
    ...patch,
  };
}

const first = makeClip('first', 'video', { inUs: 200_000, outUs: 1_200_000 });
const second = makeClip('second', 'video', { inUs: 300_000, outUs: 1_300_000 });
const overlay = makeClip('overlay', 'video2', { startUs: 500_000, outUs: 500_000 });
const music = makeClip('music', 'music', { startUs: 1_500_000, outUs: 300_000 });
const clips = [first, second, overlay, music];

describe('activeClipsAt', () => {
  test('V1 片段按首尾相接定位，素材内时间 = 入点 + 片内偏移', () => {
    const active = activeClipsAt(clips, 1_500_000);
    expect(active.video?.clip.id).toBe('second');
    expect(active.video?.sourceUs).toBe(800_000);
  });

  test('上层片段在自己的时段内盖住 V1', () => {
    expect(visibleVideoTrack(activeClipsAt(clips, 700_000))).toBe('video2');
    expect(visibleVideoTrack(activeClipsAt(clips, 1_200_000))).toBe('video');
  });

  test('同一上层轨道重叠时取后开始的片段', () => {
    const early = makeClip('early', 'video2', { startUs: 0 });
    const late = makeClip('late', 'video2', { startUs: 500_000 });
    expect(activeClipsAt([first, early, late], 800_000).video2?.clip.id).toBe('late');
  });

  test('到成片结尾返回空；音轨只在自己的区间内', () => {
    expect(activeClipsAt(clips, 2_000_000)).toEqual({});
    expect(activeClipsAt(clips, 1_600_000).music?.sourceUs).toBe(100_000);
    expect(activeClipsAt(clips, 1_000_000).music).toBeUndefined();
  });

  test('全部视频轨为空时没有可见轨道', () => {
    expect(visibleVideoTrack({})).toBeUndefined();
  });
});

describe('programDuration', () => {
  test('成片时长取所有视频轨的最晚结束时间，音轨不延长成片', () => {
    const lateOverlay = makeClip('late', 'video2', { startUs: 2_500_000 });
    const longMusic = makeClip('long', 'music', { outUs: 9_000_000 });
    expect(programDuration(clips)).toBe(2_000_000);
    expect(programDuration([...clips, lateOverlay])).toBe(3_500_000);
    expect(programDuration([...clips, longMusic])).toBe(2_000_000);
  });

  test('V1 播完后上层片段继续播放', () => {
    const lateOverlay = makeClip('late', 'video2', { startUs: 2_500_000 });
    const active = activeClipsAt([...clips, lateOverlay], 3_000_000);
    expect(visibleVideoTrack(active)).toBe('video2');
    expect(active.video).toBeUndefined();
    expect(visibleVideoTrack(activeClipsAt([...clips, lateOverlay], 2_200_000))).toBeUndefined();
  });
});

describe('nextClipAfter', () => {
  test('返回该轨道之后最先开始的片段', () => {
    expect(nextClipAfter(clips, 'video', 200_000)?.id).toBe('second');
    expect(nextClipAfter(clips, 'video', 1_200_000)).toBeUndefined();
    expect(nextClipAfter(clips, 'music', 0)?.id).toBe('music');
  });
});

describe('剪辑占位块', () => {
  const placeholder = makeClip('note', 'video', {
    sourceId: '',
    note: { kind: '冷开场', title: '摔倒', hint: '' },
  });

  test('占位块的时间里 V1 没有正在播放的片段，之后的片段照常按位置播放', () => {
    const clips = [placeholder, first];
    expect(activeClipsAt(clips, 500_000).video).toBeUndefined();
    expect(activeClipsAt(clips, 1_500_000).video?.clip.id).toBe('first');
    expect(nextClipAfter(clips, 'video', 0)?.id).toBe('first');
  });
});
