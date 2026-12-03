import type { Entity, VideoSpec } from '../../shared/domain';
import type { EditSubtitle, TranslationTrack } from './subtitles';
import type { SubtitleStyle } from './subtitle-style';
import {
  withRelativeCanvasScale,
  type EditGraphic,
  type GraphicAsset,
  type GraphicCenter,
  type GraphicPosition,
} from './graphics';
import type { ClipMask } from './clip-mask';
import type { GraphicMotion } from './graphic-motion';
import { outputFrame, type OutputCanvas } from './output-canvas';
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
  /** 自定义显示名称；留空时回退到素材名称或文件名。 */
  name?: string;
  /**
   * V1 上的剪辑占位块：没有素材（sourceId 为空），只提醒这里设计了一个环节（如冷开场），
   * 时长由 inUs–outUs 表示；放进素材替换后就是普通片段，不再带 note。
   */
  note?: EditNoteLabel;
  // 这个片段与 V1 上下一个片段之间的转场（只在 V1）；最后一个片段的转场作用在成片结尾。
  transitionOut?: EditTransition;
  // 片段遮罩：把画面裁成圆形、椭圆或圆角矩形，边缘羽化，形状外透明（只用于视频轨）。
  mask?: ClipMask;
  // 播放速度：大于 1 为快放、小于 1 为慢放，缺省 1。inUs–outUs 仍是素材区间，时间轴上的长度按速度换算。
  speed?: number;
}
export const MIN_CLIP_SPEED = 0.25;
export const MAX_CLIP_SPEED = 4;
// 属性面板里的常用速度。
export const CLIP_SPEED_PRESETS = [0.5, 0.75, 1, 1.5, 2];
/** 片段速度，缺省为 1。 */
export function clipSpeed(clip: Pick<EditClip, 'speed'>) {
  return clip.speed ?? 1;
}
/** 片段在时间轴上占的长度（微秒）：素材区间长度除以速度。 */
export function clipLengthUs(clip: Pick<EditClip, 'inUs' | 'outUs' | 'speed'>) {
  return Math.round((clip.outUs - clip.inUs) / clipSpeed(clip));
}
/** 片段在时间轴上的结束时刻。 */
export function clipEndUs(clip: Pick<EditClip, 'startUs' | 'inUs' | 'outUs' | 'speed'>) {
  return clip.startUs + clipLengthUs(clip);
}
/** 片段内时间轴偏移（从片段开始算）对应的素材时刻。 */
export function clipSourceUs(clip: Pick<EditClip, 'inUs' | 'speed'>, offsetUs: number) {
  return clip.inUs + offsetUs * clipSpeed(clip);
}
export type TransitionType = 'flash' | 'dip' | 'zoom' | 'dissolve' | 'slide' | 'wipe' | 'motion';
export type TransitionSound = 'whoosh' | 'ding';
/** 不重叠转场：前一段最后半程和后一段开头半程做效果，片段位置和成片时长不变。 */
export interface EditTransition {
  type: TransitionType;
  durationUs: number;
  sound?: TransitionSound;
  // 音效音量 0–1，缺省 0.6。
  soundVolume?: number;
  /** 仅 type === 'motion' 时存在：类 Remotion 动态过场（透明 WebM 全屏跨接缝覆盖）。 */
  motion?: GraphicMotion;
  /** 动态过场的代表帧缩略图文件 ID（用于首帧防空白与属性展示）。 */
  posterFileId?: string;
}
/** 占位块上显示的说明。 */
export interface EditNoteLabel {
  kind: string;
  title: string;
  hint: string;
}
/**
 * 素材栏「剪辑占位」页里的一个占位：由“剪辑要点分析”从剧本读出，只是备注，
 * 和素材没有绑定。推荐素材按视频段记录，起止相对该段当前采用的视频。
 */
export interface EditNote extends EditNoteLabel {
  id: string;
  placement: 'start' | 'end' | 'none';
  durationUs: number;
  suggestions: { segmentId: string; inUs: number; outUs: number }[];
}
/** 项目共享音频素材（BGM / 音效）的剪辑引用摘要，按项目已采纳版本列出。 */
export interface SharedAudioAsset {
  assetId: string;
  versionId: string;
  fileId: string;
  type: 'bgm' | 'sfx';
  name: string;
  description?: string;
  durationUs: number;
}

export interface EditSource extends Entity {
  videoId: string;
  fileId: string;
  title: string;
  // 本地导入素材的原始文件名；自定义名称清空时回退显示这里。
  fileName?: string;
  // 本地导入素材的自定义显示名称；未设置时 title 显示文件名或自动关联的名称。
  customTitle?: string;
  kind: 'video' | 'audio';
  durationUs: number;
  hasAudio: boolean;
  resultId?: string;
  segmentId?: string;
  // 引用项目共享 BGM / 音效素材时记录来源身份，复用原媒体文件不重复复制。
  sharedAssetId?: string;
  sharedAssetVersionId?: string;
  audioCategory?: 'bgm' | 'sfx';
  defaultInUs: number;
  defaultOutUs: number;
  // 同一段落第几次生成（按生成时间从 1 开始）；读取时计算，不落库，导入素材没有。
  version?: number;
  // 是否放在剪辑素材栏。未设置时：导入素材在栏中，生成结果不在（采用版本和时间轴在用的素材总会显示）。
  inLibrary?: boolean;
  // 以下读取时按来源分镜段计算，不落库；导入素材没有。
  // 剪辑用途：A-roll 铺进 V1，B-roll 默认不铺。
  roll?: 'a-roll' | 'b-roll';
  // B-roll 讲解对应的主线原句，“按标注插入”时用它找插入时刻。
  sourceLine?: string;
  // A-roll 分镜段的各镜头文字与结束时刻（相对该段视频开头），没有字幕时用来找原句说完的时刻。
  spokenLines?: { text: string; endUs: number }[];
}
/** 某个版式下单个图文的位置与大小覆写；未记录的图文沿用当前坐标。 */
export interface EditGraphicLayout {
  id: string;
  position?: GraphicPosition;
  center?: GraphicCenter;
  scale?: number;
  canvasScale?: number;
}

/** 某个版式下单个字幕的样式覆写（例如竖屏时单独调高某条字幕）。 */
export interface EditSubtitleLayoutOverride {
  id: string;
  style?: SubtitleStyle;
}

/** 共享同一条时间轴的不同成片版式（如 16:9 横屏版、9:16 竖屏版）。 */
export interface EditVariant {
  id: string;
  name: string;
  canvas?: OutputCanvas;
  subtitleStyle?: SubtitleStyle;
  translationStyle?: SubtitleStyle;
  subtitleOverrides?: EditSubtitleLayoutOverride[];
  graphicLayouts?: EditGraphicLayout[];
  /** 在当前版式中隐藏的视觉轨道（如 'video2'、'graphic-1'、'subtitle'）。 */
  hiddenTracks?: string[];
}

export interface EditDocument extends Entity {
  videoId: string;
  spec: VideoSpec;
  // 独立于制作规格的成片画布；缺省沿用原画幅。
  canvas?: OutputCanvas;
  // 多版式剪辑：当前激活的版式 id 与所有版式的布局覆写；单版式工程不写这两个字段。
  activeVariantId?: string;
  variants?: EditVariant[];
  // 当前生效的隐藏轨道（按轨道行 id 记录，如 'video2'、'graphic-1'、'subtitle'）。
  hiddenTracks?: string[];
  clips: EditClip[];
  sourceSignature: string;
  // 视频轨数量（1–3），用于记住空的上层轨道；缺省为 1。
  videoTrackCount?: number;
  // 手动添加、暂时没有片段的音轨；有片段的音轨总会显示，不必记在这里。缺省为空。
  audioTracks?: AudioTrack[];
  // 字幕轨（成片时间轴上的时间）；没有字幕时不写这个字段，保持旧数据形态。
  subtitles?: EditSubtitle[];
  // 原声字幕轨的默认样式；单条字幕的 style 覆盖其中的项。
  subtitleStyle?: SubtitleStyle;
  // 译文轨独立保存语言和默认样式，即使删空也可继续手动补录。
  translationTrack?: TranslationTrack;
  // 图文轨（词汇卡、角标、标题等）；没有图文时不写这个字段。
  graphics?: EditGraphic[];
  // 图文轨数量（1–3），用于记住空的上层图文轨；缺省为 1。
  graphicTrackCount?: number;
  // 素材栏「图文」页里的图文素材（从剧本提取、手动新建、导入的图片）；没有时不写。
  graphicLibrary?: GraphicAsset[];
  // 素材栏「剪辑占位」页里的占位（剪辑要点分析的结果）；没有时不写。
  notes?: EditNote[];
}
export interface EditOutput extends Entity {
  /** 任务完成时释放。导出期间即使文档或撤销栈更新，FFmpeg 仍可读取对应版本。 */
  graphicFileIds?: string[];
  videoId: string;
  editId: string;
  editRevision: number;
  signature: string;
  variantId?: string;
  purpose: 'preview' | 'export';
  /** 缺省包含字幕，兼容旧导出；无字幕版单独缓存，不改动字幕轨。 */
  includeSubtitles?: boolean;
  // cancelled：用户在处理中取消。
  status: 'running' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled';
  // 处理进度（0–1），只在处理中、由服务从内存里附上，不落库。
  progress?: number;
  fileId?: string;
  error?: string;
  durationUs?: number;
}
export function editDuration(clips: EditClip[]) {
  return clips.filter((c) => c.track === 'video').reduce((n, c) => n + clipLengthUs(c), 0);
}
// 成片时长：V1 首尾相接的长度，与上层视频片段最晚结束时间取较大者。
// V1 播完后上层片段继续播放，下面没有画面的地方是黑屏；音轨不延长成片。
export function programDuration(clips: EditClip[]) {
  let endUs = editDuration(clips);
  for (const clip of clips) {
    if (isOverlayTrack(clip.track)) endUs = Math.max(endUs, clipEndUs(clip));
  }
  return endUs;
}
export function positionedClips(clips: EditClip[]) {
  let at = 0;
  return clips.map((c) => {
    if (c.track !== 'video') return c;
    const next = { ...c, startUs: at };
    at += clipLengthUs(c);
    return next;
  });
}
export function upgradeCanvasScales<
  T extends Pick<EditDocument, 'spec' | 'canvas' | 'graphics' | 'graphicLibrary'>,
>(doc: T): T {
  const frame = outputFrame(doc);
  const upgrade = <G extends EditGraphic | GraphicAsset>(items: G[] | undefined) =>
    items?.some((item) => item.canvas && item.scale !== undefined)
      ? items.map((item) => withRelativeCanvasScale(item, frame))
      : items;
  const graphics = upgrade(doc.graphics);
  const graphicLibrary = upgrade(doc.graphicLibrary);
  if (graphics === doc.graphics && graphicLibrary === doc.graphicLibrary) return doc;
  return { ...doc, graphics, graphicLibrary };
}

// 只有一条视频轨、没有字幕和图文时保持旧格式，已有工程的签名和预览缓存不变。
export function editContent(
  doc: Pick<
    EditDocument,
    | 'clips'
    | 'spec'
    | 'canvas'
    | 'videoTrackCount'
    | 'subtitles'
    | 'graphics'
    | 'audioTracks'
    | 'graphicTrackCount'
    | 'graphicLibrary'
    | 'notes'
    | 'subtitleStyle'
    | 'translationTrack'
    | 'activeVariantId'
    | 'variants'
    | 'hiddenTracks'
  >,
) {
  const content: Record<string, unknown> = { spec: doc.spec, clips: positionedClips(doc.clips) };
  if (doc.canvas) content.canvas = doc.canvas;
  if ((doc.videoTrackCount ?? 1) > 1) content.videoTrackCount = doc.videoTrackCount;
  if (doc.subtitles?.length) content.subtitles = doc.subtitles;
  if (doc.graphics?.length) content.graphics = doc.graphics;
  if (doc.audioTracks?.length) content.audioTracks = doc.audioTracks;
  if ((doc.graphicTrackCount ?? 1) > 1) content.graphicTrackCount = doc.graphicTrackCount;
  // 图文素材不影响成片画面，但改了也要保存，所以一并算进内容（未保存判断、撤销都靠它）。
  if (doc.graphicLibrary?.length) content.graphicLibrary = doc.graphicLibrary;
  if (doc.notes?.length) content.notes = doc.notes;
  if (doc.subtitleStyle) content.subtitleStyle = doc.subtitleStyle;
  if (doc.translationTrack) content.translationTrack = doc.translationTrack;
  if (doc.hiddenTracks?.length) content.hiddenTracks = doc.hiddenTracks;
  if (doc.variants?.length) {
    if (doc.activeVariantId) content.activeVariantId = doc.activeVariantId;
    content.variants = doc.variants;
  }
  return JSON.stringify(content);
}
// 保留素材入点（含可变帧率时间戳），把视频片段在时间轴上的长度取整到输出帧，拼接与声音才能对齐；
// 变速片段按速度换算回素材出点。上层片段的开始时间也对齐到帧。
export function quantizedClips(
  clips: EditClip[],
  fps: number,
  sources: Pick<EditSource, 'id' | 'durationUs'>[],
) {
  return positionedClips(
    clips.map((c) => {
      if (!isVideoTrack(c.track)) return c;
      const speed = clipSpeed(c);
      const source = sources.find((s) => s.id === c.sourceId),
        available = source
          ? Math.floor(((source.durationUs - c.inUs) * fps) / speed / 1e6 + 0.0001)
          : Infinity;
      const frames = Math.min(available, Math.max(1, Math.round((clipLengthUs(c) * fps) / 1e6)));
      return {
        ...c,
        startUs: isOverlayTrack(c.track)
          ? Math.round(Math.round((c.startUs * fps) / 1e6) * (1e6 / fps))
          : c.startUs,
        outUs: Math.min(
          source?.durationUs ?? Infinity,
          c.inUs + Math.round((Math.max(0, frames) * 1e6 * speed) / fps),
        ),
      };
    }),
  );
}
