import { describe, expect, test } from 'vitest';
import {
  editContent,
  editDuration,
  isOverlayTrack,
  isVideoTrack,
  positionedClips,
  quantizedClips,
  videoTrackNumber,
  type EditClip,
} from '../../src/features/editing/types';
import type { VideoSpec } from '../../src/shared/domain';

const spec = { aspectRatio: '16:9', width: 1280, height: 720, fps: 24 } as VideoSpec;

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

describe('轨道判断', () => {
  test('区分视频轨、上层轨和音轨', () => {
    expect(isVideoTrack('video')).toBe(true);
    expect(isVideoTrack('video2')).toBe(true);
    expect(isVideoTrack('music')).toBe(false);
    expect(isOverlayTrack('video')).toBe(false);
    expect(isOverlayTrack('video3')).toBe(true);
    expect(videoTrackNumber('video')).toBe(1);
    expect(videoTrackNumber('video3')).toBe(3);
    expect(videoTrackNumber('sfx')).toBe(0);
  });
});

describe('上层片段定位', () => {
  const clips = [
    makeClip('a', 'video'),
    makeClip('overlay', 'video2', { startUs: 1_234_567 }),
    makeClip('b', 'video'),
  ];

  test('positionedClips 只重排 V1，上层保持开始时间', () => {
    const positioned = positionedClips(clips);
    expect(positioned.map((clip) => clip.startUs)).toEqual([0, 1_234_567, 1_000_000]);
  });

  test('editDuration 只累计 V1', () => {
    expect(editDuration(clips)).toBe(2_000_000);
  });

  test('quantizedClips 把上层开始时间和时长对齐到帧', () => {
    const overlay = makeClip('overlay', 'video2', {
      startUs: 1_010_000,
      inUs: 0,
      outUs: 510_000,
    });
    const [quantized] = quantizedClips([overlay], 24, [
      { id: 'source-overlay', durationUs: 2_000_000 },
    ]);
    expect(quantized.startUs).toBe(1_000_000);
    expect(quantized.outUs).toBe(500_000);
  });
});

describe('editContent', () => {
  const clips = [makeClip('a', 'video'), makeClip('m', 'music')];

  test('单轨时与旧格式完全一致', () => {
    const legacy = JSON.stringify({ spec, clips: positionedClips(clips) });
    expect(editContent({ spec, clips })).toBe(legacy);
    expect(editContent({ spec, clips, videoTrackCount: 1 })).toBe(legacy);
  });

  test('多条视频轨计入内容', () => {
    expect(editContent({ spec, clips, videoTrackCount: 2 })).not.toBe(editContent({ spec, clips }));
  });
});
