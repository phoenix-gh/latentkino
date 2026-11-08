import { describe, expect, test } from 'vitest';
import {
  applyTimelineMove,
  canRemoveAudioTrack,
  canRemoveVideoTrack,
  visibleAudioTracks,
  dropClip,
  moveClipToTrack,
  timelineRows,
} from '../../src/features/editing/timeline-tracks';
import type { EditClip, EditSource } from '../../src/features/editing/types';

function makeSource(id: string, kind: EditSource['kind'] = 'video'): EditSource {
  return {
    id,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    videoId: 'video',
    fileId: `file-${id}`,
    title: id,
    kind,
    durationUs: 4_000_000,
    hasAudio: true,
    defaultInUs: 0,
    defaultOutUs: 1_000_000,
  };
}

function makeClip(id: string, track: EditClip['track'], patch: Partial<EditClip> = {}): EditClip {
  return {
    id,
    sourceId: track === 'music' || track === 'sfx' ? 'audio' : 'clip-source',
    track,
    inUs: 0,
    outUs: 1_000_000,
    startUs: 0,
    volume: 1,
    ...patch,
  };
}

const videoSource = makeSource('clip-source');
const audioSource = makeSource('audio', 'audio');
const sources = [videoSource, audioSource];

describe('timelineRows', () => {
  test('上层视频轨排在 V1 上方，最高轨在最前', () => {
    expect(timelineRows(1)).toEqual(['video', 'music', 'sfx']);
    expect(timelineRows(2)).toEqual(['video2', 'video', 'music', 'sfx']);
    expect(timelineRows(3)).toEqual(['video3', 'video2', 'video', 'music', 'sfx']);
  });

  test('只列出给定的音轨', () => {
    expect(timelineRows(1, [])).toEqual(['video']);
    expect(timelineRows(2, ['sfx'])).toEqual(['video2', 'video', 'sfx']);
  });
});

describe('visibleAudioTracks', () => {
  test('有片段的音轨总会显示，空音轨只在手动添加后显示', () => {
    expect(visibleAudioTracks({ clips: [] })).toEqual([]);
    expect(visibleAudioTracks({ clips: [makeClip('m', 'sfx')] })).toEqual(['sfx']);
    expect(visibleAudioTracks({ clips: [makeClip('m', 'sfx')], audioTracks: ['music'] })).toEqual([
      'music',
      'sfx',
    ]);
  });

  test('只能删除没有片段的音轨', () => {
    expect(canRemoveAudioTrack({ clips: [makeClip('m', 'music')] }, 'music')).toBe(false);
    expect(canRemoveAudioTrack({ clips: [makeClip('m', 'music')] }, 'sfx')).toBe(true);
  });
});

describe('canRemoveVideoTrack', () => {
  test('只能删除最上层的空轨道', () => {
    expect(canRemoveVideoTrack([makeClip('a', 'video2')], 3)).toBe(true);
    expect(canRemoveVideoTrack([makeClip('a', 'video3')], 3)).toBe(false);
    expect(canRemoveVideoTrack([], 1)).toBe(false);
  });
});

describe('dropClip', () => {
  const doc = { clips: [makeClip('v1', 'video'), makeClip('v2', 'video')] };
  const input = { source: videoSource, fps: 24, durationUs: 2_000_000 };

  test('拖到 V2：放在落点，开始时间对齐到帧，默认静音', () => {
    const result = dropClip(doc, { ...input, rowTrack: 'video2', pointerUs: 1_010_000 });
    const dropped = result.clips.find((clip) => clip.id === result.clipId)!;
    expect(dropped).toMatchObject({ track: 'video2', startUs: 1_000_000, volume: 0 });
  });

  test('视频素材拖到音轨行时插入 V1', () => {
    const result = dropClip(doc, { ...input, rowTrack: 'music', pointerUs: 1_600_000 })!;
    expect(result.clips.filter((clip) => clip.track === 'video').map((clip) => clip.id)).toEqual([
      'v1',
      'v2',
      result.clipId,
    ]);
  });

  test('音频素材拖到音效轨，从落点开始并截到成片结尾', () => {
    const result = dropClip(doc, {
      ...input,
      source: { ...audioSource, defaultOutUs: 4_000_000 },
      rowTrack: 'sfx',
      pointerUs: 500_000,
    })!;
    const dropped = result.clips.find((clip) => clip.id === result.clipId)!;
    expect(dropped).toMatchObject({
      track: 'sfx',
      startUs: 500_000,
      outUs: 1_500_000,
      volume: 0.5,
    });
  });
});

describe('applyTimelineMove', () => {
  const clips = [
    makeClip('a', 'video'),
    makeClip('b', 'video', { startUs: 1_000_000 }),
    makeClip('m', 'music', { startUs: 300_000 }),
  ];
  const unchanged = (clip: EditClip) => ({
    id: clip.id,
    track: clip.track,
    startUs: clip.startUs,
    inUs: clip.inUs,
    outUs: clip.outUs,
  });

  test('V1 片段移到 V2 保留开始时间，V1 剩余片段重新接上', () => {
    const moved = applyTimelineMove(
      clips,
      [
        unchanged(clips[0]),
        { ...unchanged(clips[1]), track: 'video2', startUs: 400_000 },
        unchanged(clips[2]),
      ],
      sources,
    )!;
    expect(moved.find((clip) => clip.id === 'b')).toMatchObject({
      track: 'video2',
      startUs: 400_000,
    });
    expect(moved.find((clip) => clip.id === 'a')?.startUs).toBe(0);
  });

  test('V2 片段移入 V1 后按开始时间排序', () => {
    const withOverlay = [...clips, makeClip('o', 'video2', { startUs: 1_500_000 })];
    const moved = applyTimelineMove(
      withOverlay,
      [
        unchanged(withOverlay[0]),
        unchanged(withOverlay[1]),
        unchanged(withOverlay[2]),
        { ...unchanged(withOverlay[3]), track: 'video', startUs: 500_000 },
      ],
      sources,
    )!;
    expect(moved.filter((clip) => clip.track === 'video').map((clip) => clip.id)).toEqual([
      'a',
      'o',
      'b',
    ]);
  });

  test('视频片段不能移到音轨，音频片段不能移到视频轨', () => {
    expect(
      applyTimelineMove(
        clips,
        [{ ...unchanged(clips[0]), track: 'music' }, unchanged(clips[1]), unchanged(clips[2])],
        sources,
      ),
    ).toBeUndefined();
    expect(
      applyTimelineMove(
        clips,
        [unchanged(clips[0]), unchanged(clips[1]), { ...unchanged(clips[2]), track: 'video2' }],
        sources,
      ),
    ).toBeUndefined();
  });
});

describe('moveClipToTrack', () => {
  const clips = [
    makeClip('a', 'video'),
    makeClip('b', 'video'),
    makeClip('o', 'video2', { startUs: 1_500_000 }),
    makeClip('m', 'music', { startUs: 300_000 }),
  ];

  test('V1 片段移到 V2 保留当前时间位置，V1 剩余片段接上', () => {
    const result = moveClipToTrack({ clips, videoTrackCount: 2 }, 'b', 'video2', sources)!;
    expect(result.find((clip) => clip.id === 'b')).toMatchObject({
      track: 'video2',
      startUs: 1_000_000,
    });
    expect(result.filter((clip) => clip.track === 'video').map((clip) => clip.id)).toEqual(['a']);
  });

  test('V2 片段移入 V1 按开始时间插入', () => {
    const early = clips.map((clip) => (clip.id === 'o' ? { ...clip, startUs: 500_000 } : clip));
    const result = moveClipToTrack({ clips: early, videoTrackCount: 2 }, 'o', 'video', sources)!;
    expect(result.filter((clip) => clip.track === 'video').map((clip) => clip.id)).toEqual([
      'a',
      'o',
      'b',
    ]);
  });

  test('目标轨道还没添加或是音频片段时不接受', () => {
    expect(moveClipToTrack({ clips, videoTrackCount: 2 }, 'a', 'video3', sources)).toBeUndefined();
    expect(moveClipToTrack({ clips, videoTrackCount: 2 }, 'm', 'video2', sources)).toBeUndefined();
  });
});
