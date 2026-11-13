import { describe, expect, test } from 'vitest';
import {
  missingMainTrackClips,
  groupVideoSources,
  insertVideoClipAfter,
  insertVideoClipAt,
  replaceClipRange,
  sourceLabel,
  videoBoundaryUs,
  videoInsertIndex,
  workingLibrary,
} from '../../src/features/editing/source-library';
import type { EditClip, EditSource } from '../../src/features/editing/types';

function makeSource(patch: Partial<EditSource> & Pick<EditSource, 'id'>): EditSource {
  return {
    revision: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    videoId: 'video',
    fileId: `file-${patch.id}`,
    title: '素材',
    kind: 'video',
    durationUs: 4_000_000,
    hasAudio: false,
    defaultInUs: 0,
    defaultOutUs: 4_000_000,
    ...patch,
  };
}

function makeClip(id: string, track: EditClip['track'] = 'video'): EditClip {
  return {
    id,
    sourceId: `source-${id}`,
    track,
    inUs: 0,
    outUs: 1_000_000,
    startUs: 0,
    volume: 1,
  };
}

describe('missingMainTrackClips', () => {
  test('按候选顺序补入，主轨使用旧版本也跳过；上层轨不阻止补入', () => {
    const sources = [
      makeSource({ id: 'old', segmentId: 'a' }),
      makeSource({ id: 'new', segmentId: 'a' }),
      makeSource({ id: 'b', segmentId: 'b' }),
      makeSource({ id: 'c', segmentId: 'c' }),
    ];
    const existing = [
      { ...makeClip('existing'), sourceId: 'old' },
      { ...makeClip('overlay', 'video2'), sourceId: 'b' },
    ];
    const candidates = ['new', 'b', 'c'].map((sourceId) => ({
      ...makeClip(sourceId),
      sourceId,
      inUs: 250_000,
      outUs: 750_000,
    }));
    const missing = missingMainTrackClips(existing, candidates, sources);
    expect(missing).toEqual(candidates.slice(1));
    expect(missingMainTrackClips([...existing, ...missing], candidates, sources)).toEqual([]);
    expect(existing).toHaveLength(2);
  });
});

describe('groupVideoSources', () => {
  const segments = [
    { id: 'seg-a', title: '开场', adoptedResultId: 'result-a2' },
    { id: 'seg-b', title: '追逐', adoptedResultId: undefined },
  ];
  const sources = [
    makeSource({ id: 'a1', segmentId: 'seg-a', resultId: 'result-a1', version: 1 }),
    makeSource({ id: 'b1', segmentId: 'seg-b', resultId: 'result-b1', version: 1 }),
    makeSource({ id: 'a2', segmentId: 'seg-a', resultId: 'result-a2', version: 2 }),
    makeSource({ id: 'a3', segmentId: 'seg-a', resultId: 'result-a3', version: 3 }),
    makeSource({ id: 'imported', title: 'broll.mp4' }),
    makeSource({ id: 'old', segmentId: 'seg-gone', resultId: 'result-old', version: 1 }),
    makeSource({ id: 'music', kind: 'audio' }),
  ];
  const clips = [
    { ...makeClip('c1'), sourceId: 'a3' },
    { ...makeClip('c2'), sourceId: 'a3' },
    { ...makeClip('c3'), sourceId: 'a1' },
  ];

  test('按段落顺序分组，采用版本排第一，其余按版本号', () => {
    const library = groupVideoSources(sources, segments, clips);
    expect(library.segments.map((group) => group.segmentId)).toEqual(['seg-a', 'seg-b']);
    expect(library.segments[0].label).toBe('01 · 开场');
    expect(library.segments[0].takes.map((take) => take.source.id)).toEqual(['a2', 'a1', 'a3']);
    expect(library.segments[0].takes[0].adopted).toBe(true);
    expect(library.segments[1].takes.map((take) => take.adopted)).toEqual([false]);
  });

  test('统计每个版本在时间轴上的使用次数', () => {
    const library = groupVideoSources(sources, segments, clips);
    const usage = Object.fromEntries(
      library.segments[0].takes.map((take) => [take.source.id, take.usage]),
    );
    expect(usage).toEqual({ a2: 0, a1: 1, a3: 2 });
  });

  test('导入素材和旧段落素材单独归组，音频不进入视频分组', () => {
    const library = groupVideoSources(sources, segments, clips);
    expect(library.imported.map((take) => take.source.id)).toEqual(['imported']);
    expect(library.detached.map((take) => take.source.id)).toEqual(['old']);
  });
});

describe('workingLibrary', () => {
  const segments = [
    { id: 'seg-a', title: '开场', adoptedResultId: 'result-a2' },
    { id: 'seg-b', title: '追逐', adoptedResultId: undefined },
    { id: 'seg-c', title: '结尾', adoptedResultId: undefined },
  ];
  const sources = [
    makeSource({ id: 'a1', segmentId: 'seg-a', resultId: 'result-a1', version: 1 }),
    makeSource({ id: 'a2', segmentId: 'seg-a', resultId: 'result-a2', version: 2 }),
    makeSource({ id: 'a3', segmentId: 'seg-a', resultId: 'result-a3', version: 3 }),
    makeSource({
      id: 'b1',
      segmentId: 'seg-b',
      resultId: 'result-b1',
      version: 1,
      inLibrary: true,
    }),
    makeSource({ id: 'c1', segmentId: 'seg-c', resultId: 'result-c1', version: 1 }),
    makeSource({ id: 'imported', title: 'broll.mp4' }),
    makeSource({ id: 'hidden-import', title: 'old.mp4', inLibrary: false }),
  ];
  const clips = [{ ...makeClip('c1'), sourceId: 'a3' }];

  test('素材栏只保留采用版本、时间轴在用、手动加入和导入的素材', () => {
    const library = workingLibrary(groupVideoSources(sources, segments, clips));
    expect(
      library.segments.map((group) => [group.segmentId, group.takes.map((t) => t.source.id)]),
    ).toEqual([
      ['seg-a', ['a2', 'a3']],
      ['seg-b', ['b1']],
    ]);
    expect(library.imported.map((take) => take.source.id)).toEqual(['imported']);
  });

  test('只有手动加入且未被使用的素材可以移出', () => {
    const library = groupVideoSources(sources, segments, clips);
    const removable = [...library.segments.flatMap((group) => group.takes), ...library.imported]
      .filter((take) => take.removable)
      .map((take) => take.source.id);
    expect(removable).toEqual(['b1', 'imported']);
  });
});

describe('sourceLabel', () => {
  test('生成素材带版本号，导入素材只显示标题', () => {
    expect(sourceLabel(makeSource({ id: 'a', title: '开场', version: 2 }))).toBe('开场 · 第 2 版');
    expect(sourceLabel(makeSource({ id: 'b', title: 'broll.mp4' }))).toBe('broll.mp4');
    expect(sourceLabel(undefined)).toBe('素材');
  });
});

describe('insertVideoClipAfter', () => {
  const clips = [makeClip('v1'), makeClip('v2'), makeClip('m1', 'music')];

  test('插在选中视频片段之后', () => {
    const next = insertVideoClipAfter(clips, makeClip('new'), 'v1');
    expect(next.map((clip) => clip.id)).toEqual(['v1', 'new', 'v2', 'm1']);
  });

  test('没有选中视频片段时追加到视频轨末尾', () => {
    expect(insertVideoClipAfter(clips, makeClip('new'), '').map((clip) => clip.id)).toEqual([
      'v1',
      'v2',
      'new',
      'm1',
    ]);
    expect(insertVideoClipAfter(clips, makeClip('new'), 'm1').map((clip) => clip.id)).toEqual([
      'v1',
      'v2',
      'new',
      'm1',
    ]);
  });
});

describe('replaceClipRange', () => {
  test('替换素材和区间，保留片段位置、编号和音量', () => {
    const clips = [makeClip('v1'), { ...makeClip('v2'), volume: 0.4 }, makeClip('v3')];
    const next = replaceClipRange(clips, 'v2', {
      sourceId: 'other',
      inUs: 500_000,
      outUs: 2_000_000,
    });
    expect(next.map((clip) => clip.id)).toEqual(['v1', 'v2', 'v3']);
    expect(next[1]).toMatchObject({
      sourceId: 'other',
      inUs: 500_000,
      outUs: 2_000_000,
      volume: 0.4,
      track: 'video',
    });
  });
});

describe('拖放插入位置', () => {
  // 三个 1 秒视频片段：0–1、1–2、2–3 秒。
  const clips = [makeClip('v1'), makeClip('v2'), makeClip('v3'), makeClip('m1', 'music')];

  test('按落点相对片段中点决定插入序号', () => {
    expect(videoInsertIndex(clips, 0)).toBe(0);
    expect(videoInsertIndex(clips, 400_000)).toBe(0);
    expect(videoInsertIndex(clips, 600_000)).toBe(1);
    expect(videoInsertIndex(clips, 1_700_000)).toBe(2);
    expect(videoInsertIndex(clips, 9_000_000)).toBe(3);
  });

  test('插入序号对应的边界时间用于显示落点指示线', () => {
    expect(videoBoundaryUs(clips, 0)).toBe(0);
    expect(videoBoundaryUs(clips, 2)).toBe(2_000_000);
    expect(videoBoundaryUs(clips, 3)).toBe(3_000_000);
  });

  test('插入到指定序号，音频片段保持在后面', () => {
    expect(insertVideoClipAt(clips, makeClip('new'), 1).map((clip) => clip.id)).toEqual([
      'v1',
      'new',
      'v2',
      'v3',
      'm1',
    ]);
  });
});
