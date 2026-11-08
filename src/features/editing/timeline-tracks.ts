// 成片剪辑时间轴的多轨规则：轨道排列、能否删除上层轨道、素材拖放落点、片段在轨道间移动。
// V1（video）首尾相接，片段顺序即 clips 中 V1 片段的顺序；V2、V3 与音轨片段按 startUs 自由摆放。
// 这里只做纯数据变换，界面负责把指针位置换算成轨道和时间。
import { insertVideoClipAt, videoInsertIndex } from './source-library';
import {
  isVideoTrack,
  positionedClips,
  videoTrackNumber,
  VIDEO_TRACKS,
  AUDIO_TRACKS,
  type AudioTrack,
  type EditClip,
  type EditDocument,
  type EditSource,
  type EditTrack,
} from './types';

export interface DropInput {
  source: EditSource;
  rowTrack: EditTrack;
  pointerUs: number;
  fps: number;
  // 当前成片时长（V1 时长），音频默认截到这里。
  durationUs: number;
}

export interface DropResult {
  clips: EditClip[];
  clipId: string;
}

export interface TimelinePlacement {
  id: string;
  track: EditTrack;
  startUs: number;
  inUs: number;
  outUs: number;
}

/** 时间轴从上到下的轨道：上层视频轨在 V1 上方，最高的一条在最前；音轨只列出要显示的。 */
export function timelineRows(
  videoTrackCount: number,
  audioTracks: readonly AudioTrack[] = AUDIO_TRACKS,
): EditTrack[] {
  const videoRows = VIDEO_TRACKS.slice(0, videoTrackCount).reverse();
  return [...videoRows, ...AUDIO_TRACKS.filter((track) => audioTracks.includes(track))];
}

/**
 * 要显示的音轨：有片段的配乐、音效轨总会显示；没有片段的只在手动添加后显示（audioTracks），
 * 用不到时不占时间轴空间。
 */
export function visibleAudioTracks(doc: Pick<EditDocument, 'clips' | 'audioTracks'>) {
  return AUDIO_TRACKS.filter(
    (track) => doc.audioTracks?.includes(track) || doc.clips.some((clip) => clip.track === track),
  );
}

/** 只能删除没有片段的音轨；有片段时先删掉或移走片段。 */
export function canRemoveAudioTrack(doc: Pick<EditDocument, 'clips'>, track: AudioTrack) {
  return !doc.clips.some((clip) => clip.track === track);
}

/** 只能删除最上层且没有片段的上层轨道，避免删除后轨道编号错位。 */
export function canRemoveVideoTrack(clips: EditClip[], videoTrackCount: number) {
  if (videoTrackCount <= 1) return false;
  const topTrack = VIDEO_TRACKS[videoTrackCount - 1];
  return !clips.some((clip) => clip.track === topTrack);
}

function snapToFrame(us: number, fps: number) {
  return Math.max(0, Math.round(Math.round((us * fps) / 1e6) * (1e6 / fps)));
}

/**
 * 素材拖到时间轴的结果；不能放下时返回 undefined。
 * 视频：落在 V1 或音轨行时按片段中点插入 V1；落在上层轨道时放在落点、默认静音。
 * 上层视频轨只由用户通过「+」添加，拖放不会新建轨道。
 * 音频：落在音效行时放音效轨，否则放配乐轨；从落点开始，默认截到成片结尾，音量减半。
 */
export function dropClip(doc: Pick<EditDocument, 'clips'>, input: DropInput): DropResult {
  const { source } = input;
  const clip: EditClip = {
    id: crypto.randomUUID(),
    sourceId: source.id,
    track: 'video',
    inUs: source.defaultInUs,
    outUs: source.defaultOutUs,
    startUs: 0,
    volume: 1,
  };

  if (source.kind === 'audio') {
    const startUs = Math.max(0, input.pointerUs);
    const remainingUs = input.durationUs - startUs;
    const audioClip: EditClip = {
      ...clip,
      track: input.rowTrack === 'sfx' ? 'sfx' : 'music',
      startUs,
      outUs:
        remainingUs > 0
          ? Math.min(source.defaultOutUs, source.defaultInUs + remainingUs)
          : source.defaultOutUs,
      volume: 0.5,
    };
    return { clips: [...doc.clips, audioClip], clipId: audioClip.id };
  }

  if (isVideoTrack(input.rowTrack) && input.rowTrack !== 'video') {
    const overlay: EditClip = {
      ...clip,
      track: input.rowTrack,
      startUs: snapToFrame(input.pointerUs, input.fps),
      volume: 0,
    };
    return { clips: [...doc.clips, overlay], clipId: overlay.id };
  }

  const index = videoInsertIndex(doc.clips, input.pointerUs);
  return { clips: insertVideoClipAt(doc.clips, clip, index), clipId: clip.id };
}

/**
 * 时间轴拖动、拉伸后的新布局。视频片段只能在视频轨之间移动、音频片段只能在音轨之间移动，
 * 违反时返回 undefined（拒绝这次改动）。V1 片段按开始时间重新排序后首尾接上。
 */
export function applyTimelineMove(
  clips: EditClip[],
  placements: TimelinePlacement[],
  sources: Pick<EditSource, 'id' | 'kind'>[],
): EditClip[] | undefined {
  const updated: EditClip[] = [];
  for (const placement of placements) {
    const clip = clips.find((item) => item.id === placement.id);
    if (!clip) return undefined;
    // 剪辑占位块没有素材：只能留在 V1 上调整顺序，长度不随拖动改变。
    if (clip.note) {
      if (placement.track !== 'video') return undefined;
      updated.push({ ...clip, track: 'video', startUs: placement.startUs });
      continue;
    }
    const source = sources.find((item) => item.id === clip.sourceId);
    if (!source) return undefined;
    if (isVideoTrack(placement.track) !== (source.kind === 'video')) return undefined;
    // 转场只在 V1：离开 V1 的片段去掉转场。
    const moved: EditClip = { ...clip, ...placement };
    if (moved.track !== 'video') delete moved.transitionOut;
    updated.push(moved);
  }
  const mainTrack = updated
    .filter((clip) => clip.track === 'video')
    .sort((left, right) => left.startUs - right.startUs);
  const others = updated.filter((clip) => clip.track !== 'video');
  return positionedClips([...mainTrack, ...others]);
}

/**
 * 把一个视频片段移到另一条视频轨（右键菜单「移到 Vn」使用；鼠标拖动换轨在 timelineChange 里处理）。
 * 片段保持当前在时间轴上的位置：移出 V1 时以它在 V1 上的开始时间作为上层开始时间，
 * 移入 V1 时按开始时间插入。音频片段或目标轨道不存在时返回 undefined。
 */
export function moveClipToTrack(
  doc: Pick<EditDocument, 'clips' | 'videoTrackCount'>,
  clipId: string,
  target: EditTrack,
  sources: Pick<EditSource, 'id' | 'kind'>[],
): EditClip[] | undefined {
  const videoTrackCount = doc.videoTrackCount ?? 1;
  if (!isVideoTrack(target) || videoTrackNumber(target) > videoTrackCount) return undefined;
  const positioned = positionedClips(doc.clips);
  if (!positioned.some((clip) => clip.id === clipId)) return undefined;
  const placements = positioned.map((clip) => ({
    id: clip.id,
    track: clip.id === clipId ? target : clip.track,
    startUs: clip.startUs,
    inUs: clip.inUs,
    outUs: clip.outUs,
  }));
  return applyTimelineMove(doc.clips, placements, sources);
}
