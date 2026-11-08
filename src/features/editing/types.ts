import type { Entity, VideoSpec } from '../../shared/domain';
import type { EditSubtitle } from './subtitles';
import type { EditGraphic, GraphicAsset } from './graphics';
// 视频轨：video 是 V1 主线（自动首尾相接，决定成片时长），video2、video3 是上层轨道（自由摆放，盖住下层画面）。
export type EditTrack = 'video' | 'video2' | 'video3' | 'music' | 'sfx';
export const VIDEO_TRACKS = ['video', 'video2', 'video3'] as const;
// 音轨：配乐、音效。没有片段的音轨默认不显示，手动添加后记在 EditDocument.audioTracks。
export type AudioTrack = 'music' | 'sfx';
export const AUDIO_TRACKS: readonly AudioTrack[] = ['music', 'sfx'];
export const MAX_VIDEO_TRACKS = VIDEO_TRACKS.length;
export function isVideoTrack(track: EditTrack) {
  return (VIDEO_TRACKS as readonly string[]).includes(track);
}
export function isOverlayTrack(track: EditTrack) {
  return track === 'video2' || track === 'video3';
}
/** 视频轨编号：V1 为 1，V2 为 2，V3 为 3；音轨为 0。 */
export function videoTrackNumber(track: EditTrack) {
  return (VIDEO_TRACKS as readonly string[]).indexOf(track) + 1;
}
export interface EditClip {
  id: string;
  sourceId: string;
  track: EditTrack;
  inUs: number;
  outUs: number;
  startUs: number;
  volume: number;
}
export interface EditSource extends Entity {
  videoId: string;
  fileId: string;
  title: string;
  kind: 'video' | 'audio';
  durationUs: number;
  hasAudio: boolean;
  resultId?: string;
  segmentId?: string;
  defaultInUs: number;
  defaultOutUs: number;
  // 同一段落第几次生成（按生成时间从 1 开始）；读取时计算，不落库，导入素材没有。
  version?: number;
  // 是否放在剪辑素材栏。未设置时：导入素材在栏中，生成结果不在（采用版本和时间轴在用的素材总会显示）。
  inLibrary?: boolean;
}
export interface EditDocument extends Entity {
  videoId: string;
  spec: VideoSpec;
  clips: EditClip[];
  sourceSignature: string;
  // 视频轨数量（1–3），用于记住空的上层轨道；缺省为 1。
  videoTrackCount?: number;
  // 手动添加、暂时没有片段的音轨；有片段的音轨总会显示，不必记在这里。缺省为空。
  audioTracks?: AudioTrack[];
  // 字幕轨（成片时间轴上的时间）；没有字幕时不写这个字段，保持旧数据形态。
  subtitles?: EditSubtitle[];
  // 图文轨（词汇卡、角标、标题等）；没有图文时不写这个字段。
  graphics?: EditGraphic[];
  // 图文轨数量（1–3），用于记住空的上层图文轨；缺省为 1。
  graphicTrackCount?: number;
  // 素材栏「图文」页里的图文素材（从剧本提取、手动新建、导入的图片）；没有时不写。
  graphicLibrary?: GraphicAsset[];
}
export interface EditOutput extends Entity {
  videoId: string;
  editId: string;
  editRevision: number;
  signature: string;
  purpose: 'preview' | 'export';
  status: 'running' | 'succeeded' | 'failed' | 'interrupted';
  fileId?: string;
  error?: string;
  durationUs?: number;
}
export function editDuration(clips: EditClip[]) {
  return clips.filter((c) => c.track === 'video').reduce((n, c) => n + c.outUs - c.inUs, 0);
}
// 成片时长：V1 首尾相接的长度，与上层视频片段最晚结束时间取较大者。
// V1 播完后上层片段继续播放，下面没有画面的地方是黑屏；音轨不延长成片。
export function programDuration(clips: EditClip[]) {
  let endUs = editDuration(clips);
  for (const clip of clips) {
    if (isOverlayTrack(clip.track)) endUs = Math.max(endUs, clip.startUs + clip.outUs - clip.inUs);
  }
  return endUs;
}
export function positionedClips(clips: EditClip[]) {
  let at = 0;
  return clips.map((c) => {
    if (c.track !== 'video') return c;
    const next = { ...c, startUs: at };
    at += c.outUs - c.inUs;
    return next;
  });
}
// 只有一条视频轨、没有字幕和图文时保持旧格式，已有工程的签名和预览缓存不变。
export function editContent(
  doc: Pick<
    EditDocument,
    | 'clips'
    | 'spec'
    | 'videoTrackCount'
    | 'subtitles'
    | 'graphics'
    | 'audioTracks'
    | 'graphicTrackCount'
    | 'graphicLibrary'
  >,
) {
  const content: Record<string, unknown> = { spec: doc.spec, clips: positionedClips(doc.clips) };
  if ((doc.videoTrackCount ?? 1) > 1) content.videoTrackCount = doc.videoTrackCount;
  if (doc.subtitles?.length) content.subtitles = doc.subtitles;
  if (doc.graphics?.length) content.graphics = doc.graphics;
  if (doc.audioTracks?.length) content.audioTracks = doc.audioTracks;
  if ((doc.graphicTrackCount ?? 1) > 1) content.graphicTrackCount = doc.graphicTrackCount;
  // 图文素材不影响成片画面，但改了也要保存，所以一并算进内容（未保存判断、撤销都靠它）。
  if (doc.graphicLibrary?.length) content.graphicLibrary = doc.graphicLibrary;
  return JSON.stringify(content);
}
// 保留素材入点（含可变帧率时间戳），把视频片段时长取整到输出帧，拼接与声音才能对齐；
// 上层片段的开始时间也对齐到帧。
export function quantizedClips(
  clips: EditClip[],
  fps: number,
  sources: Pick<EditSource, 'id' | 'durationUs'>[],
) {
  return positionedClips(
    clips.map((c) => {
      if (!isVideoTrack(c.track)) return c;
      const source = sources.find((s) => s.id === c.sourceId),
        available = source
          ? Math.floor(((source.durationUs - c.inUs) * fps) / 1e6 + 0.0001)
          : Infinity;
      const frames = Math.min(available, Math.max(1, Math.round(((c.outUs - c.inUs) * fps) / 1e6)));
      return {
        ...c,
        startUs: isOverlayTrack(c.track)
          ? Math.round(Math.round((c.startUs * fps) / 1e6) * (1e6 / fps))
          : c.startUs,
        outUs: Math.min(
          source?.durationUs ?? Infinity,
          c.inUs + Math.round((Math.max(0, frames) * 1e6) / fps),
        ),
      };
    }),
  );
}
