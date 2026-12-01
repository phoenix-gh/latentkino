// 成片剪辑素材的整理规则：把同一段落的多次生成归成一组；
// 素材栏只放“工作素材”（采用版本、时间轴在用、手动加入、导入），其他版本只在版本选择弹窗里出现；
// 以及把素材监视器里截取的区间插入或替换到视频轨。
// 视频轨片段的先后顺序就是 clips 数组里视频片段的顺序，startUs 由 positionedClips 重新计算。
import type { Segment } from '../../shared/domain';
import { clipLengthUs, type EditClip, type EditSource } from './types';

export interface VideoSourceTake {
  source: EditSource;
  adopted: boolean;
  // 时间轴上引用这个素材的片段数量。
  usage: number;
  // 是否显示在素材栏。
  inLibrary: boolean;
  // 只有手动加入（或导入）且没被采用、没被时间轴使用的素材可以移出素材栏。
  removable: boolean;
}

export interface SegmentSourceGroup {
  segmentId: string;
  label: string;
  // 采用版本排第一，其余按版本号升序。
  takes: VideoSourceTake[];
}

export interface VideoSourceLibrary {
  segments: SegmentSourceGroup[];
  // 本地导入的视频。
  imported: VideoSourceTake[];
  // 已被重新规划替换的旧段落结果，仅在时间轴仍引用时由服务端返回。
  detached: VideoSourceTake[];
}

export interface ClipRange {
  sourceId: string;
  inUs: number;
  outUs: number;
}

type SegmentSummary = Pick<Segment, 'id' | 'title' | 'adoptedResultId'>;

// 素材拖到时间轴时的数据类型。素材种类写进类型名，因为拖动经过（dragover）时浏览器只给类型、不给数据，
// 落点指示线需要据此判断落到视频轨还是音轨。
const EDIT_SOURCE_DRAG_PREFIX = 'application/x-mk-edit-source-';
const SHARED_AUDIO_DRAG_PREFIX = 'application/x-mk-edit-shared-audio-';

export function editSourceDragType(kind: EditSource['kind']) {
  return `${EDIT_SOURCE_DRAG_PREFIX}${kind}`;
}

/** 从拖动数据类型里读出素材种类；不是剪辑素材时返回 undefined。 */
export function draggedSourceKind(types: readonly string[]): EditSource['kind'] | undefined {
  if (types.includes(editSourceDragType('video'))) return 'video';
  if (types.includes(editSourceDragType('audio'))) return 'audio';
  return undefined;
}

/** 项目共享音频（BGM / 音效）拖到时间轴时的数据类型，类别写进类型名以便 dragover 选择默认音轨。 */
export function sharedAudioDragType(type: 'bgm' | 'sfx') {
  return `${SHARED_AUDIO_DRAG_PREFIX}${type}`;
}

export function draggedSharedAudioType(types: readonly string[]): 'bgm' | 'sfx' | undefined {
  if (types.includes(sharedAudioDragType('bgm'))) return 'bgm';
  if (types.includes(sharedAudioDragType('sfx'))) return 'sfx';
  return undefined;
}

export function sourceLabel(source: Pick<EditSource, 'title' | 'version'> | undefined) {
  if (!source) return '素材';
  return source.version ? `${source.title} · 第 ${source.version} 版` : source.title;
}

/** 时间轴与属性面板显示的片段名称：有自定义名称时优先显示，否则回退到素材名称或文件名。 */
export function clipDisplayLabel(
  clip: Pick<EditClip, 'name'> | undefined,
  source: Pick<EditSource, 'title' | 'version'> | undefined,
) {
  const customName = clip?.name?.trim();
  if (customName) return customName;
  return sourceLabel(source);
}

export function groupVideoSources(
  sources: EditSource[],
  segments: SegmentSummary[],
  clips: Pick<EditClip, 'sourceId'>[],
): VideoSourceLibrary {
  const usageBySource = new Map<string, number>();
  for (const clip of clips) {
    usageBySource.set(clip.sourceId, (usageBySource.get(clip.sourceId) ?? 0) + 1);
  }
  const videoSources = sources.filter((source) => source.kind === 'video');
  const activeSegmentIds = new Set(segments.map((segment) => segment.id));

  function toTake(source: EditSource, adoptedResultId?: string): VideoSourceTake {
    const adopted = !!source.resultId && source.resultId === adoptedResultId;
    const usage = usageBySource.get(source.id) ?? 0;
    const pinned = source.inLibrary ?? !source.segmentId;
    return {
      source,
      adopted,
      usage,
      inLibrary: adopted || usage > 0 || pinned,
      removable: pinned && !adopted && usage === 0,
    };
  }

  const segmentGroups: SegmentSourceGroup[] = [];
  segments.forEach((segment, index) => {
    const takes = videoSources
      .filter((source) => source.segmentId === segment.id)
      .map((source) => toTake(source, segment.adoptedResultId))
      .sort(compareTakes);
    if (!takes.length) return;
    segmentGroups.push({
      segmentId: segment.id,
      label: `${String(index + 1).padStart(2, '0')} · ${segment.title}`,
      takes,
    });
  });

  return {
    segments: segmentGroups,
    imported: videoSources.filter((source) => !source.segmentId).map((source) => toTake(source)),
    detached: videoSources
      .filter((source) => source.segmentId && !activeSegmentIds.has(source.segmentId))
      .map((source) => toTake(source)),
  };
}

/** 素材栏视图：只保留工作素材，没有工作素材的段落整组不显示。 */
export function workingLibrary(library: VideoSourceLibrary): VideoSourceLibrary {
  const keep = (takes: VideoSourceTake[]) => takes.filter((take) => take.inLibrary);
  return {
    segments: library.segments
      .map((group) => ({ ...group, takes: keep(group.takes) }))
      .filter((group) => group.takes.length > 0),
    imported: keep(library.imported),
    detached: keep(library.detached),
  };
}

function compareTakes(left: VideoSourceTake, right: VideoSourceTake) {
  if (left.adopted !== right.adopted) return left.adopted ? -1 : 1;
  return (left.source.version ?? 0) - (right.source.version ?? 0);
}

/** 候选沿用服务端的分镜顺序和可铺主轨规则；同段任一版本已在 V1 时不重复补入。 */
export function missingMainTrackClips(
  clips: EditClip[],
  candidates: EditClip[],
  sources: EditSource[],
): EditClip[] {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const mainClips = clips.filter((clip) => clip.track === 'video');
  const usedSources = new Set(mainClips.map((clip) => clip.sourceId));
  const usedSegments = new Set(
    mainClips.map((clip) => sourceById.get(clip.sourceId)?.segmentId).filter(Boolean),
  );
  return candidates.filter((clip) => {
    const segmentId = sourceById.get(clip.sourceId)?.segmentId;
    if (usedSources.has(clip.sourceId) || (segmentId && usedSegments.has(segmentId))) return false;
    usedSources.add(clip.sourceId);
    if (segmentId) usedSegments.add(segmentId);
    return true;
  });
}

/** 插到选中视频片段之后；选中的不是视频片段或没有选中时，追加到视频轨末尾。 */
export function insertVideoClipAfter(
  clips: EditClip[],
  clip: EditClip,
  afterClipId: string,
): EditClip[] {
  const videoClips = clips.filter((item) => item.track === 'video');
  const anchorIndex = videoClips.findIndex((item) => item.id === afterClipId);
  const insertIndex = anchorIndex >= 0 ? anchorIndex + 1 : videoClips.length;
  return insertVideoClipAt(clips, clip, insertIndex);
}

/** 插到视频轨第 index 个位置（0 为最前）；音频片段顺序不变。 */
export function insertVideoClipAt(clips: EditClip[], clip: EditClip, index: number): EditClip[] {
  const videoClips = clips.filter((item) => item.track === 'video');
  const audioClips = clips.filter((item) => item.track !== 'video');
  const safeIndex = Math.max(0, Math.min(videoClips.length, index));
  videoClips.splice(safeIndex, 0, clip);
  return [...videoClips, ...audioClips];
}

// 视频轨片段首尾相接，按数组顺序累加得到各片段的起止时间。
function videoSpans(clips: EditClip[]) {
  let cursorUs = 0;
  return clips
    .filter((clip) => clip.track === 'video')
    .map((clip) => {
      const startUs = cursorUs;
      cursorUs += clipLengthUs(clip);
      return { startUs, endUs: cursorUs };
    });
}

/** 拖放到视频轨时的插入序号：落点越过某个片段的中点，就插在它之后。 */
export function videoInsertIndex(clips: EditClip[], dropUs: number) {
  return videoSpans(clips).filter((span) => (span.startUs + span.endUs) / 2 < dropUs).length;
}

/** 插入序号对应的片段边界时间，用于显示落点指示线。 */
export function videoBoundaryUs(clips: EditClip[], index: number) {
  const spans = videoSpans(clips);
  if (index <= 0 || !spans.length) return 0;
  return spans[Math.min(index, spans.length) - 1].endUs;
}

/** 用另一个素材区间替换片段，保留片段编号、轨道和音量，位置不变。 */
export function replaceClipRange(
  clips: EditClip[],
  targetClipId: string,
  range: ClipRange,
): EditClip[] {
  return clips.map((clip) =>
    clip.id === targetClipId
      ? // 替换剪辑占位块时去掉 note，换成普通片段。
        { ...clip, sourceId: range.sourceId, inUs: range.inUs, outUs: range.outUs, note: undefined }
      : clip,
  );
}
