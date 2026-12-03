import { createHash, randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { coverPublishTexts, MAIN_PUBLISH_LANGUAGE } from '../../shared/cover/publish';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { GraphicDraftMedia, type GraphicDraftUpdate } from './graphic-draft-media';
import { loopingApngInput, probeImagePlayback } from './animated-image-input';
import type { ImagePlayback } from './animated-image';
import {
  removeOrphanedFiles,
  removeRecordsAndOrphans,
  unlinkFiles,
} from '../projects/project-removal';
import { assetHistoryVersions } from '../../shared/asset-editing';
import { isAudioMediaAsset } from '../../shared/asset-content';
import { graphicCanvasSchema, type GraphicCanvas } from './graphic-canvas';
import { graphicMotionSchema, type GraphicMotion } from './graphic-motion';
import type { ProjectService } from '../projects/service';
import type { BoardShot } from '../storyboard/types';
import { storyText } from '../b-roll/markers';
import { isNoteClip, MAX_NOTE_US, MIN_NOTE_US, withoutNoteClips } from './note-clips';
import {
  MAX_TRANSITION_US,
  MIN_TRANSITION_US,
  SOUND_LEAD_US,
  isBlendTransition,
  transitionWindows,
} from './transitions';
import { clipTransitionFilters } from './transition-render';
import { TRANSITION_SOUND_FILTERS } from './transition-sounds';
import {
  maskBackground,
  maskExpression,
  maskShapeKey,
  normalizeMask,
  type ClipMask,
} from './clip-mask';
import type { TransitionSound } from './types';
import {
  assert,
  StudioError,
  type GenerationResult,
  type Asset,
  type AssetVersion,
  type MediaFile,
  type Job,
  type Video,
  type Project,
  type StageRevision,
} from '../../shared/domain';
import {
  ffmpegFilterPath,
  probeAudioSource,
  probeGraphicImage,
  probeMedia,
  resolveToolPath,
  runMediaTool,
} from '../media/process';
import { frameFit, frameFitFilter } from './frame-fit';
import {
  CANVAS_RATIOS,
  MAX_CANVAS_SCALE,
  MIN_CANVAS_SCALE,
  evenFrame,
  outputCanvasFilter,
  outputFrame,
  storedCanvas,
} from './output-canvas';
import {
  MAX_GRAPHIC_TRACKS,
  MIN_GRAPHIC_US,
  imageLayout,
  withRelativeCanvasScale,
  graphicMediaIds,
  parseScriptGraphicMarkers,
  type EditGraphic,
  type GraphicAsset,
  type SharedGraphicAsset,
  type GraphicContent,
  GRAPHIC_FONTS,
  type GraphicFont,
} from './graphics';
import {
  buildAss,
  buildSrt,
  placeTranscript,
  SUBTITLE_TRANSLATION_LANGUAGES,
  upgradeSubtitleTracks,
  type EditSubtitle,
  type TranscriptCue,
} from './subtitles';
import {
  MIN_SUBTITLE_BACKGROUND_OPACITY,
  MIN_SUBTITLE_WIDTH,
  normalizeSubtitleStyle,
  type SubtitleLayout,
} from './subtitle-style';
import type { SubtitleRecognizer } from './subtitle-model';
import { translateSubtitles, type TranslateSubtitleBatch } from './subtitle-translation';
import {
  editContent,
  upgradeCanvasScales,
  editDuration,
  programDuration,
  positionedClips,
  quantizedClips,
  clipLengthUs,
  clipSpeed,
  MAX_CLIP_SPEED,
  MIN_CLIP_SPEED,
  isOverlayTrack,
  isVideoTrack,
  MAX_VIDEO_TRACKS,
  videoTrackNumber,
  type EditClip,
  type EditDocument,
  type EditOutput,
  type EditSource,
  type EditVariant,
  type SharedAudioAsset,
} from './types';
import { syncActiveVariant, variantDocumentForRender, variantRatioLabel } from './variants';
export const editSignature = (doc: Parameters<typeof editContent>[0]) =>
  createHash('sha256')
    .update(editContent(upgradeCanvasScales(doc)))
    .digest('hex');

export interface EditRenderTarget {
  variantId?: string;
  name: string;
  ratio: string;
  signature: string;
  isActive: boolean;
}

/**
 * 计算已保存剪辑文档所有可导出版式的渲染签名与画幅比例。
 * 导出记录写入的是剥离 variants/activeVariantId 后的版式签名，发布与导出查询统一用这里对齐。
 */
export function editRenderTargets(doc: EditDocument): EditRenderTarget[] {
  const upgraded = upgradeSubtitleTracks(doc);
  if (upgraded.variants?.length) {
    return upgraded.variants.map((variant) => {
      const variantDoc = variantDocumentForRender(upgraded, variant.id);
      return {
        variantId: variant.id,
        name: variant.name,
        ratio: variantRatioLabel(upgraded.spec.aspectRatio, variant.canvas),
        signature: editSignature(variantDoc),
        isActive: variant.id === upgraded.activeVariantId,
      };
    });
  }
  const ratio = variantRatioLabel(upgraded.spec.aspectRatio, upgraded.canvas);
  return [
    {
      name: ratio,
      ratio,
      signature: editSignature(variantDocumentForRender(upgraded)),
      isActive: true,
    },
  ];
}

function isPortraitRatio(ratio: string): boolean {
  const [width, height] = ratio.split(':').map(Number);
  return Number.isFinite(width) && Number.isFinite(height) && height > width;
}

function isLandscapeRatio(ratio: string): boolean {
  const [width, height] = ratio.split(':').map(Number);
  return Number.isFinite(width) && Number.isFinite(height) && width > height;
}

function wechatTargetPriority(target: EditRenderTarget): number {
  if (target.ratio === '9:16') return 0;
  if (isPortraitRatio(target.ratio)) return 1;
  return target.isActive ? 2 : 3;
}

function bilibiliTargetPriority(target: EditRenderTarget): number {
  if (target.ratio === '16:9') return 0;
  if (isLandscapeRatio(target.ratio)) return 1;
  return target.isActive ? 2 : 3;
}

function extractHashtags(text: string): string[] {
  return Array.from(
    text.matchAll(/(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)/gu),
    (match) => match[1],
  );
}

const canvasSchema = z
  .object({
    ratio: z.enum(CANVAS_RATIOS),
    scale: z.number().min(MIN_CANVAS_SCALE).max(MAX_CANVAS_SCALE),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  })
  .strict()
  .optional();
/**
 * 同一段落的生成结果按生成时间编号（第 1 版、第 2 版…），供素材栏区分多次生成。
 * 生成时间相同时保持结果列表原有顺序（稳定排序）。
 */
function segmentResultVersions(
  results: Pick<GenerationResult, 'id' | 'segmentId' | 'createdAt'>[],
) {
  const versions = new Map<string, number>();
  const countBySegment = new Map<string, number>();
  const ordered = [...results].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  for (const result of ordered) {
    if (!result.segmentId) continue;
    const version = (countBySegment.get(result.segmentId) ?? 0) + 1;
    countBySegment.set(result.segmentId, version);
    versions.set(result.id, version);
  }
  return versions;
}
const micros = z.number().int().nonnegative();
const noteLabelShape = {
  kind: z.string().min(1).max(40),
  title: z.string().max(200),
  hint: z.string().max(1000),
};
// 剪辑占位块没有素材，sourceId 为空，带 note。
const clipSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string(),
  track: z.enum(['video', 'video2', 'video3', 'music', 'sfx']),
  inUs: micros,
  outUs: micros,
  startUs: micros,
  volume: z.number().min(0).max(2),
  name: z
    .string()
    .trim()
    .max(100)
    .transform((value) => value || undefined)
    .optional(),
  speed: z.number().min(MIN_CLIP_SPEED).max(MAX_CLIP_SPEED).optional(),
  note: z.object(noteLabelShape).optional(),
  transitionOut: z
    .object({
      type: z.enum(['flash', 'dip', 'zoom', 'dissolve', 'slide', 'wipe', 'motion']),
      durationUs: micros,
      sound: z.enum(['whoosh', 'ding']).optional(),
      soundVolume: z.number().min(0).max(1).optional(),
      motion: graphicMotionSchema.optional(),
      posterFileId: z.string().min(1).optional(),
    })
    .optional(),
  mask: z
    .object({
      shape: z.enum(['circle', 'ellipse', 'rounded']),
      centerX: z.number().min(0).max(1),
      centerY: z.number().min(0).max(1),
      width: z.number().min(0.02).max(1),
      height: z.number().min(0.02).max(1),
      feather: z.number().min(0).max(0.5),
      radius: z.number().min(0).max(0.5).optional(),
      background: z
        .string()
        .regex(/^#[0-9A-Fa-f]{6}$/)
        .optional(),
    })
    .optional(),
});
const noteSchema = z.object({
  id: z.string().min(1),
  ...noteLabelShape,
  placement: z.enum(['start', 'end', 'none']),
  durationUs: micros,
  suggestions: z
    .array(z.object({ segmentId: z.string().min(1), inUs: micros, outUs: micros }))
    .max(10),
});
// 字幕样式：每项可选；颜色 #RRGGBB，背景还可以是 'none'（单条字幕去掉默认背景）。
const subtitleStyleSchema = z
  .object({
    positionX: z.number().min(0).max(1).optional(),
    positionY: z.number().min(0).max(1).optional(),
    maxWidth: z.number().min(MIN_SUBTITLE_WIDTH).max(1).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    background: z
      .string()
      .regex(/^(#[0-9a-fA-F]{6}|none)$/)
      .optional(),
    backgroundOpacity: z.number().min(MIN_SUBTITLE_BACKGROUND_OPACITY).max(1).optional(),
    backgroundRadius: z.number().min(0).max(1).optional(),
  })
  .strict();
// 界面量好的字幕排版：每条最多 20 行，宽度不超过 8K 画面。
const subtitleLayoutsSchema = z
  .record(
    z.string().min(1),
    z.object({
      rows: z.array(z.string().max(500)).min(1).max(20),
      width: z.number().min(0).max(8192),
    }),
  )
  .optional();
const translationLanguageSchema = z
  .string()
  .refine((code) => SUBTITLE_TRANSLATION_LANGUAGES.some((language) => language.code === code));
const subtitleSchema = z.object({
  id: z.string().min(1),
  startUs: micros,
  endUs: micros,
  text: z.string().max(500),
  track: z.literal('translation').optional(),
  translation: z
    .object({ language: translationLanguageSchema, text: z.string().trim().min(1).max(500) })
    .optional(),
  style: subtitleStyleSchema.optional(),
});
const variantGraphicLayoutSchema = z
  .object({
    id: z.string().min(1),
    position: z
      .enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'center', 'right'])
      .optional(),
    center: z
      .object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
      })
      .strict()
      .optional(),
    scale: z.number().min(0.05).max(1).optional(),
    canvasScale: z.number().min(0.05).max(1).optional(),
  })
  .strict();
const variantSubtitleOverrideSchema = z
  .object({
    id: z.string().min(1),
    style: subtitleStyleSchema.optional(),
  })
  .strict();
const hiddenTracksSchema = z.array(z.string().min(1).max(30)).max(20).optional();
const variantSchema = z
  .object({
    id: z.string().min(1).max(60),
    name: z.string().trim().min(1).max(40),
    canvas: canvasSchema,
    subtitleStyle: subtitleStyleSchema.optional(),
    translationStyle: subtitleStyleSchema.optional(),
    subtitleOverrides: z.array(variantSubtitleOverrideSchema).max(5000).optional(),
    graphicLayouts: z.array(variantGraphicLayoutSchema).max(500).optional(),
    hiddenTracks: hiddenTracksSchema,
  })
  .strict();
// 图文的外观（素材和时间轴上的图文共用）：文字图文至少一行，图片图文必须带图片。
const MAX_GRAPHIC_IMAGE_NAME_LENGTH = 200;
const graphicContentShape = {
  canvas: graphicCanvasSchema.optional(),
  motion: graphicMotionSchema.optional(),
  template: z.enum(['card', 'corner', 'title', 'image']),
  color: z.enum(['yellow', 'white', 'purple', 'custom']).optional(),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  textColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  backgroundOpacity: z.number().min(0).max(1).optional(),
  position: z
    .enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'center', 'right'])
    .optional(),
  center: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  scale: z.number().positive().max(1).optional(),
  canvasScale: z.number().min(0.05).max(1).optional(),
  opacity: z.number().min(0.1).max(1).optional(),
  // 只接受预设字体，字体名会写进 ASS 覆盖标签。
  font: z
    .enum(GRAPHIC_FONTS.map((font) => font.family) as [GraphicFont, ...GraphicFont[]])
    .optional(),
  image: z
    .object({
      fileId: z.string().min(1),
      format: z.enum(['still', 'gif', 'apng']).optional(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      name: z.string().max(MAX_GRAPHIC_IMAGE_NAME_LENGTH).optional(),
    })
    .optional(),
  lines: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string().max(300),
        atUs: micros,
        rows: z.array(z.string().max(300)).max(20).optional(),
        widthEm: z.number().positive().max(200).optional(),
      }),
    )
    .max(12),
};
const graphicSchema = z.object({
  id: z.string().min(1),
  startUs: micros,
  endUs: micros,
  track: z.number().int().min(1).max(MAX_GRAPHIC_TRACKS).optional(),
  ...graphicContentShape,
});
const graphicAssetSchema = z.object({
  id: z.string().min(1),
  origin: z.enum(['script', 'manual']),
  hint: z.string().max(200).optional(),
  ...graphicContentShape,
});
// 语言检测、环境音误识别过滤、空隙补识与时间修正都会影响结果，变更规则时递增版本使旧缓存失效。
const TRANSCRIPT_CACHE_VERSION = 9;
/** 字幕识别：每次识别前按设置取当前识别方式（本地 whisper 或 API）；测试可替换成假的识别。 */
export interface SubtitleRecognition {
  recognizer: (onPrepare: () => void) => SubtitleRecognizer | Promise<SubtitleRecognizer>;
  translator?: (project: Project, videoId: string, language: string) => TranslateSubtitleBatch;
  /** 字幕前后留出的毫秒数；识别缓存不含它，改设置后重新生成即可生效。 */
  paddingMs?: () => number;
}
/** 字幕识别进度：phase 缺省为逐段识别，model 为准备模型，translation 为翻译第二行。 */
export interface SubtitleProgress {
  phase?: 'model' | 'translation';
  done: number;
  total: number;
}
/** 变速片段的画面时间戳：从 0 开始，再按速度压缩或拉长。速度为 1 时与原来的写法相同。 */
function speedPts(speed: number) {
  return speed === 1 ? 'setpts=PTS-STARTPTS' : `setpts=(PTS-STARTPTS)/${speed}`;
}

/**
 * 变速片段的声音：atempo 保持音调只改快慢，单个滤镜只接受 0.5–2 倍，
 * 超出范围时串联多个（如 0.25 倍 = 0.5 × 0.5，4 倍 = 2 × 2）。速度为 1 时不加滤镜。
 */
export function withoutHiddenTracks(doc: EditDocument): EditDocument {
  const hidden = new Set(doc.hiddenTracks ?? []);
  if (!hidden.size) return doc;
  const clips = doc.clips.filter((clip) => !isOverlayTrack(clip.track) || !hidden.has(clip.track));
  const graphics = doc.graphics?.filter((item) => !hidden.has(`graphic-${item.track ?? 1}`));
  const subtitles = doc.subtitles?.filter((item) =>
    item.track === 'translation' ? !hidden.has('translation') : !hidden.has('subtitle'),
  );
  return {
    ...doc,
    clips,
    ...(graphics ? { graphics } : {}),
    ...(subtitles ? { subtitles } : {}),
  };
}

export function tempoFilters(speed: number) {
  const factors: number[] = [];
  let remaining = speed;
  while (remaining > 2) {
    factors.push(2);
    remaining /= 2;
  }
  while (remaining < 0.5) {
    factors.push(0.5);
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1) > 1e-6) factors.push(Number(remaining.toFixed(6)));
  return factors.map((factor) => `,atempo=${factor}`).join('');
}

export class EditingService {
  private imageTimings = new Map<string, Promise<ImagePlayback | null>>();

  graphicImagePlayback(fileId: string) {
    assert(this.db.require<MediaFile>('file', fileId).mime.startsWith('image/'), 'INVALID_MEDIA');
    const path = this.media.resolve(fileId);
    const cached = this.imageTimings.get(fileId);
    if (cached) return cached;
    const pending = probeImagePlayback(path).catch((error) => {
      if (this.imageTimings.get(fileId) === pending) this.imageTimings.delete(fileId);
      throw error;
    });
    if (this.imageTimings.size >= 128)
      this.imageTimings.delete(this.imageTimings.keys().next().value!);
    this.imageTimings.set(fileId, pending);
    return pending;
  }
  private graphicDrafts: GraphicDraftMedia;
  private waveforms = new Map<string, Promise<{ fileId: string }>>();
  // 正在处理的预览、成片：用于取消（中止 ffmpeg）和读进度（0–1，只在内存里，不落库）。
  private renders = new Map<string, { controller: AbortController; progress: number }>();
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private media: MediaStore,
    private notify: (event: unknown) => void,
    private recognition?: SubtitleRecognition,
  ) {
    this.graphicDrafts = new GraphicDraftMedia(db);
    for (const o of db.list<EditOutput>('edit_output'))
      if (o.status === 'running') {
        db.put(
          'edit_output',
          o.id,
          {
            ...o,
            graphicFileIds: undefined,
            status: 'interrupted',
            error: '上次处理已中断，请重新生成。',
          },
          o.revision,
        );
        this.releaseGraphicFiles(o.graphicFileIds ?? []);
      }
  }
  updateGraphicDraft(input: GraphicDraftUpdate) {
    const parsed = z
      .object({
        videoId: z.string().uuid(),
        sessionId: z.string().uuid(),
        action: z.enum(['open', 'sync', 'close', 'discard']),
        fileIds: z.array(z.string().uuid()).optional(),
      })
      .parse(input);
    if (parsed.action === 'open') this.db.require<Video>('video', parsed.videoId);
    return this.graphicDrafts.update(parsed);
  }
  releaseWorkspaceDrafts() {
    return this.graphicDrafts.releaseWorkspace();
  }
  private releaseGraphicFiles(ids: string[]) {
    if (ids.length) void unlinkFiles(this.db.transaction(() => removeOrphanedFiles(this.db, ids)));
  }
  get(videoId: string) {
    const { project, video, segments, results } = this.projects.editingSources(videoId);
    // 按来源分镜段标上剪辑用途、讲解原句和镜头台词，供 V1 初始铺放和“按标注插入”使用。
    const boardShots = new Map(
      this.db.list<BoardShot>('board_shot', videoId).map((shot) => [shot.id, shot]),
    );
    const boardShotOf = (segmentId?: string) => {
      const segment = segments.find((item) => item.id === segmentId);
      const boardShotId = segment?.planSource?.boardShotId;
      return { segment, shot: boardShotId ? boardShots.get(boardShotId) : undefined };
    };
    const isBRoll = (segmentId: string) => boardShotOf(segmentId).shot?.roll === 'b-roll';
    // 签名只看铺进 V1 的 A-roll（B-roll 生成或重新采用不改变签名；某段改成 B-roll 时它从签名里消失）。
    // 剪辑工程建好后不再随段落更新自动或一键重铺 V1，已有剪辑始终保留，新结果从素材栏手动换入。
    const signature = createHash('sha256')
      .update(
        JSON.stringify({
          spec: video.spec,
          segments: segments
            .filter((s) => !isBRoll(s.id))
            .map((s) => ({
              id: s.id,
              result: s.adoptedResultId,
              range: s.adoptedSelection,
              state: s.continuityState,
            })),
        }),
      )
      .digest('hex');
    let sources = this.db.list<EditSource>('edit_source', videoId);
    // 只登记当前段落的生成结果；重新规划或删除后被替换的段落（active 为 false）不进素材库。
    const activeSegmentIds = new Set(segments.map((segment) => segment.id));
    for (const r of results.filter(
      (r) => r.segmentId && r.info && activeSegmentIds.has(r.segmentId),
    ))
      if (!sources.some((s) => s.resultId === r.id)) {
        const segment = segments.find((s) => s.id === r.segmentId),
          durationUs = Math.round(r.info!.durationSeconds * 1e6);
        if (durationUs > 0)
          sources.push(
            this.db.put(
              'edit_source',
              randomUUID(),
              {
                videoId,
                fileId: r.fileId,
                title: segment?.title ?? '生成片段',
                kind: 'video' as const,
                durationUs,
                hasAudio: r.info!.hasAudio,
                resultId: r.id,
                segmentId: r.segmentId,
                defaultInUs: 0,
                defaultOutUs: durationUs,
              },
              0,
              videoId,
            ).data,
          );
      }
    const resultVersions = segmentResultVersions(results);
    const sharedAssetsById = new Map(
      this.db
        .list<Asset>('asset', project.id)
        .filter((asset) => !asset.deletedAt)
        .map((asset) => [asset.id, asset]),
    );
    sources = sources.map((source) => {
      if (source.sharedAssetId) {
        const sharedAsset = sharedAssetsById.get(source.sharedAssetId);
        if (sharedAsset && sharedAsset.name !== source.title) {
          return { ...source, title: sharedAsset.name };
        }
        return source;
      }
      if (source.kind === 'audio' && !source.customTitle && !source.fileName) {
        const originalFileName = source.title;
        const knownTitle = this.resolveKnownMediaTitle(originalFileName);
        if (knownTitle) {
          return {
            ...source,
            title: knownTitle,
            fileName: originalFileName,
            customTitle: knownTitle,
          };
        }
      }
      const segment = source.resultId
        ? segments.find((s) => s.adoptedResultId === source.resultId)
        : undefined;
      const version = source.resultId ? resultVersions.get(source.resultId) : undefined;
      const annotated = version ? { ...source, version } : source;
      return segment?.adoptedSelection
        ? {
            ...annotated,
            defaultInUs: segment.adoptedSelection.inUs,
            defaultOutUs: segment.adoptedSelection.outUs,
          }
        : annotated;
    });
    sources = sources.map((source) => {
      const { segment, shot } = boardShotOf(source.segmentId);
      if (!shot) return source;
      const roll = shot.roll ?? 'a-roll';
      // 只有采用的版本带原句：按标注插入只插采用版本，其他版本留给用户手动选择。
      const adopted = !!source.resultId && segment?.adoptedResultId === source.resultId;
      if (roll === 'b-roll')
        return shot.sourceLine && adopted
          ? { ...source, roll, sourceLine: shot.sourceLine }
          : { ...source, roll };
      // 旧的多段拆分各段只拍了分镜段的一部分，镜头时刻对不上，不提供台词时刻。
      const whole = (segment?.planSource?.partCount ?? 1) === 1;
      return whole
        ? {
            ...source,
            roll,
            spokenLines: shot.shots.map((beat) => ({
              text: beat.text,
              endUs: Math.round(beat.end * 1e6),
            })),
          }
        : { ...source, roll };
    });
    const initialClips = quantizedClips(
      segments.flatMap((s) => {
        if (!s.adoptedResultId || isBRoll(s.id)) return [];
        const source = sources.find(
          (r) => r.kind === 'video' && r.resultId === s.adoptedResultId && r.segmentId === s.id,
        );
        if (
          !source ||
          s.continuityState === 'needs_review' ||
          (video.productionMode === 'continuous' && s.continuityState !== 'confirmed')
        )
          return [];
        return [
          {
            id: randomUUID(),
            sourceId: source.id,
            track: 'video' as const,
            inUs: source.defaultInUs,
            outUs: source.defaultOutUs,
            startUs: 0,
            volume: 1,
          },
        ];
      }),
      video.spec.fps,
      sources,
    ).filter((c) => c.outUs > c.inUs);
    const existing = this.db.list<EditDocument>('edit', videoId)[0];
    // 尚未采用任何段落前打开过剪辑页会留下空工程；段落采用后再次进入时自动按最新已采用 A-roll 回填 V1，
    // 已有片段、字幕、图文、占位备注的工程，以及同一来源签名下手动清空的工程均不覆盖。
    const emptyStaleEdit =
      existing &&
      existing.clips.length === 0 &&
      !existing.subtitles?.length &&
      !existing.graphics?.length &&
      !existing.notes?.length &&
      existing.sourceSignature !== signature &&
      initialClips.length > 0;
    const document: EditDocument = emptyStaleEdit
      ? this.db.put(
          'edit',
          existing.id,
          {
            ...upgradeCanvasScales(upgradeSubtitleTracks(existing)),
            spec: video.spec,
            clips: positionedClips(initialClips),
            sourceSignature: signature,
          },
          existing.revision,
          videoId,
        ).data
      : ((existing && upgradeCanvasScales(upgradeSubtitleTracks(existing))) ??
        this.db.put(
          'edit',
          randomUUID(),
          {
            videoId,
            spec: video.spec,
            clips: positionedClips(initialClips),
            sourceSignature: signature,
          },
          0,
          videoId,
        ).data);
    // 素材库显示导入的文件和当前段落的结果；旧段落的结果只在已有剪辑仍用到时保留。
    const usedSourceIds = new Set(document.clips.map((clip) => clip.sourceId));
    const visibleSources = sources.filter(
      (source) =>
        !source.segmentId || activeSegmentIds.has(source.segmentId) || usedSourceIds.has(source.id),
    );
    return {
      document,
      sharedGraphicAssets: this.db.list<SharedGraphicAsset>('shared_graphic', project.id),
      sharedAudioAssets: this.listSharedAudioAssets(project.id),
      sources: visibleSources,
      initialClips: positionedClips(initialClips),
      sourceSignature: signature,
      sourceChanged: document.sourceSignature !== signature,
      signature: editSignature(document),
      outputs: this.db
        .list<EditOutput>('edit_output', videoId)
        .map((item) =>
          item.status === 'running' && this.renders.has(item.id)
            ? { ...item, progress: this.renders.get(item.id)!.progress }
            : item,
        ),
    };
  }
  wechatPublishInfo(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    const cover = video.cover;
    const wechatPlan = cover?.platforms?.wechat;
    const publishText = cover && coverPublishTexts(cover)[MAIN_PUBLISH_LANGUAGE];
    const description = wechatPlan?.publishDescription.trim()
      ? wechatPlan.publishDescription
      : (publishText?.description ?? '');
    const shortTitle = wechatPlan?.publishTitle.trim() || publishText?.title.trim() || video.title;
    const topics = extractHashtags(description);
    return {
      source: 'mk-video-studio',
      version: 1,
      platform: 'wechat-channels',
      shortTitle,
      description,
      topics: [...new Set(topics)],
      videoPath: this.resolvePublishedVideoPath(videoId, wechatTargetPriority),
      coverPath: this.publishFilePath(wechatPlan?.adoptedFileId ?? cover?.adoptedFileId),
    };
  }

  bilibiliPublishInfo(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    const cover = video.cover;
    const bilibiliPlan = cover?.platforms?.bilibili;
    const publishText = cover && coverPublishTexts(cover)[MAIN_PUBLISH_LANGUAGE];
    const description = bilibiliPlan?.publishDescription.trim()
      ? bilibiliPlan.publishDescription
      : (publishText?.description ?? '');
    const title = bilibiliPlan?.publishTitle.trim() || publishText?.title.trim() || video.title;
    // B 站简介通常不带 #话题，若本平台简介没有标签，回退从通用文案或其他中文平台话题提取建议标签（最多 10 个）。
    const tagSources = [
      bilibiliPlan?.publishDescription ?? '',
      publishText?.description ?? '',
      cover?.platforms?.wechat?.publishDescription ?? '',
      cover?.platforms?.xiaohongshu?.publishDescription ?? '',
      cover?.platforms?.douyin?.publishDescription ?? '',
    ];
    const tags: string[] = [];
    for (const source of tagSources) {
      for (const topic of extractHashtags(source)) {
        if (!tags.includes(topic)) tags.push(topic);
        if (tags.length >= 10) break;
      }
      if (tags.length >= 10) break;
    }
    const adoptedByRatio = bilibiliPlan?.adoptedFileIdsByRatio;
    const coverPath = this.publishFilePath(
      adoptedByRatio?.['16:9'] ?? bilibiliPlan?.adoptedFileId ?? cover?.adoptedFileId,
    );
    const coverPath4x3 = this.publishFilePath(adoptedByRatio?.['4:3']);
    return {
      source: 'mk-video-studio',
      version: 1,
      platform: 'bilibili',
      title,
      description,
      tags,
      videoPath: this.resolvePublishedVideoPath(videoId, bilibiliTargetPriority),
      coverPath,
      coverPath4x3,
    };
  }

  youtubePublishInfo(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    const cover = video.cover;
    const youtubePlan = cover?.platforms?.youtube;
    const publishTexts = cover ? coverPublishTexts(cover) : undefined;
    const englishText = publishTexts?.en;
    const mainText = publishTexts?.[MAIN_PUBLISH_LANGUAGE];
    const title =
      youtubePlan?.publishTitle.trim() ||
      englishText?.title.trim() ||
      mainText?.title.trim() ||
      video.title;
    const description = youtubePlan?.publishDescription.trim()
      ? youtubePlan.publishDescription
      : englishText?.description.trim()
        ? englishText.description
        : (mainText?.description ?? '');
    const adoptedByRatio = youtubePlan?.adoptedFileIdsByRatio;
    const coverPath = this.publishFilePath(
      adoptedByRatio?.['16:9'] ?? youtubePlan?.adoptedFileId ?? cover?.adoptedFileId,
    );
    return {
      source: 'mk-video-studio',
      version: 1,
      platform: 'youtube',
      title,
      description,
      videoPath: this.resolvePublishedVideoPath(videoId, bilibiliTargetPriority),
      coverPath,
    };
  }

  douyinPublishInfo(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    const cover = video.cover;
    const douyinPlan = cover?.platforms?.douyin;
    const publishText = cover && coverPublishTexts(cover)[MAIN_PUBLISH_LANGUAGE];
    const description = douyinPlan?.publishDescription.trim()
      ? douyinPlan.publishDescription
      : (publishText?.description ?? '');
    const title = douyinPlan?.publishTitle.trim() || publishText?.title.trim() || video.title;
    const topicSources = [
      description,
      publishText?.description ?? '',
      cover?.platforms?.wechat?.publishDescription ?? '',
      cover?.platforms?.xiaohongshu?.publishDescription ?? '',
    ];
    const topics: string[] = [];
    for (const source of topicSources) {
      for (const topic of extractHashtags(source)) {
        if (!topics.includes(topic)) topics.push(topic);
        if (topics.length >= 5) break;
      }
      if (topics.length >= 5) break;
    }
    const adoptedByRatio = douyinPlan?.adoptedFileIdsByRatio;
    const coverPath = this.publishFilePath(
      adoptedByRatio?.['3:4'] ??
        adoptedByRatio?.['9:16'] ??
        douyinPlan?.adoptedFileId ??
        cover?.adoptedFileId,
    );
    // 抖音同时支持 4:3 横封面：优先抖音自己的 4:3，未单独制作时复用 B 站已采用的 4:3 横封面。
    const coverPath4x3 = this.publishFilePath(
      adoptedByRatio?.['4:3'] ?? cover?.platforms?.bilibili?.adoptedFileIdsByRatio?.['4:3'],
    );
    return {
      source: 'mk-video-studio',
      version: 1,
      platform: 'douyin',
      title,
      description,
      topics,
      videoPath: this.resolvePublishedVideoPath(videoId, wechatTargetPriority),
      coverPath,
      coverPath4x3,
    };
  }

  private resolvePublishedVideoPath(
    videoId: string,
    priority: (target: EditRenderTarget) => number,
  ): string {
    // 发布页可以直接打开，只读取已保存的剪辑，不为尚未剪辑的视频创建时间轴。
    const savedEdit = this.db.list<EditDocument>('edit', videoId)[0];
    if (!savedEdit) return '';
    const succeededExports = this.db
      .list<EditOutput>('edit_output', videoId)
      .filter(
        (output) =>
          output.editId === savedEdit.id &&
          output.purpose === 'export' &&
          output.status === 'succeeded' &&
          output.fileId,
      );
    const orderedTargets = [...editRenderTargets(savedEdit)].sort(
      (left, right) => priority(left) - priority(right),
    );
    for (const target of orderedTargets) {
      const matched = succeededExports.filter((output) => output.signature === target.signature);
      // 同一版式内优先带字幕的最新成功导出；只有无字幕版本可用时也直接拿来发布。
      const candidates = [
        ...matched.filter((output) => output.includeSubtitles !== false).reverse(),
        ...matched.filter((output) => output.includeSubtitles === false).reverse(),
      ];
      for (const output of candidates) {
        const path = this.publishFilePath(output.fileId);
        if (path) return path;
      }
    }
    return '';
  }

  private publishFilePath(fileId: string | undefined): string {
    if (!fileId) return '';
    try {
      return this.media.resolve(fileId);
    } catch (error) {
      // 数据迁移或手工移走文件后仍可复制文案，但不能给插件一个失效的路径。
      if (
        error instanceof Error &&
        'code' in error &&
        ['NOT_FOUND', 'ENOENT', 'ENOTDIR'].includes(String(error.code))
      )
        return '';
      throw error;
    }
  }

  save(input: EditDocument): EditDocument {
    const old = this.db.require<EditDocument>('edit', input.id);
    assert(old.videoId === input.videoId, 'VIDEO_MISMATCH');
    assert(
      old.revision === input.revision,
      'REVISION_CONFLICT',
      '剪辑工程已更新，请重新打开后编辑。',
    );
    const video = this.projects.workspace(old.videoId).video;
    const currentSpec = video.spec;
    const parsedCanvas = canvasSchema.safeParse(input.canvas);
    assert(parsedCanvas.success, 'INVALID_CANVAS', '成片画布设置无效。');
    const canvas = storedCanvas(parsedCanvas.data);
    assert(
      JSON.stringify(input.spec) === JSON.stringify(old.spec) ||
        JSON.stringify(input.spec) === JSON.stringify(currentSpec),
      'INVALID_SPEC',
      '请通过视频设置修改规格，再更新剪辑视频轨。',
    );
    const clips = z.array(clipSchema).max(1000).parse(input.clips),
      sources = this.db.list<EditSource>('edit_source', input.videoId),
      ids = new Set<string>();
    const videoTrackCount = input.videoTrackCount ?? 1;
    assert(
      Number.isInteger(videoTrackCount) &&
        videoTrackCount >= 1 &&
        videoTrackCount <= MAX_VIDEO_TRACKS,
      'INVALID_TRACK_COUNT',
      '视频轨数量超出范围。',
    );
    for (const c of clips) {
      assert(
        videoTrackNumber(c.track) <= videoTrackCount,
        'INVALID_TRACK',
        '片段所在视频轨不存在。',
      );
      assert(!ids.has(c.id), 'DUPLICATE_CLIP');
      ids.add(c.id);
      // 遮罩只作用于画面，音轨片段不能带。
      assert(!c.mask || isVideoTrack(c.track), 'INVALID_MASK', '只有视频片段可以加遮罩。');
      // 转场只在 V1，时长在允许范围内；动效转场必须携带合法的动态图文定义。
      if (c.transitionOut) {
        assert(
          c.track === 'video' &&
            c.transitionOut.durationUs >= MIN_TRANSITION_US &&
            c.transitionOut.durationUs <= MAX_TRANSITION_US,
          'INVALID_TRANSITION',
          '转场只能加在 V1 片段上，时长 0.1–3 秒。',
        );
        if (c.transitionOut.type === 'motion') {
          assert(c.transitionOut.motion, 'INVALID_TRANSITION', '动态过场缺少动态图文定义。');
          this.validateMotionSources(c.transitionOut.motion, video.projectId);
          if (c.transitionOut.posterFileId) {
            this.validateGraphicImage(c.transitionOut.posterFileId, video.projectId);
          }
        }
      }
      // 剪辑占位块：只能在 V1，没有素材，时长在允许范围内。
      if (c.note) {
        assert(
          c.track === 'video' &&
            !c.sourceId &&
            c.inUs === 0 &&
            c.outUs >= MIN_NOTE_US &&
            c.outUs <= MAX_NOTE_US,
          'INVALID_NOTE_CLIP',
          '剪辑占位块只能放在 V1，时长 0.5–10 秒。',
        );
        continue;
      }
      const source = sources.find((s) => s.id === c.sourceId);
      assert(source, 'INVALID_SOURCE', '素材不属于当前视频。');
      assert(
        c.outUs > c.inUs && c.outUs <= source.durationUs,
        'INVALID_RANGE',
        '裁剪区间超出素材范围。',
      );
      assert(
        isVideoTrack(c.track) ? source.kind === 'video' : source.kind === 'audio',
        'INVALID_TRACK',
      );
      this.media.resolve(source.fileId);
    }
    const normalized = quantizedClips(clips, input.spec.fps, sources);
    assert(
      normalized.every((c) => c.outUs > c.inUs),
      'INVALID_RANGE',
      '视频片段至少需要保留一帧。',
    );
    assert(
      editDuration(clips) <= 6 * 3600 * 1e6 && clips.every((c) => c.startUs <= 6 * 3600 * 1e6),
      'INVALID_DURATION',
      '剪辑时长超出支持范围。',
    );
    const parsedTrack = z
      .object({ language: translationLanguageSchema, style: subtitleStyleSchema.optional() })
      .optional()
      .safeParse(input.translationTrack);
    assert(parsedTrack.success, 'INVALID_SUBTITLE_STYLE', '字幕样式无效。');
    const { subtitles, translationTrack } = upgradeSubtitleTracks({
      subtitles: this.validSubtitles(input.subtitles),
      subtitleStyle: input.subtitleStyle,
      translationTrack: parsedTrack.data,
    });
    const translatedCount = subtitles.filter((item) => item.track === 'translation').length;
    assert(
      (!translatedCount || translationTrack) &&
        translatedCount <= 5000 &&
        subtitles.length - translatedCount <= 5000,
      'INVALID_SUBTITLE',
      '字幕内容无效。',
    );
    const subtitleStyleParsed = subtitleStyleSchema.optional().safeParse(input.subtitleStyle);
    assert(subtitleStyleParsed.success, 'INVALID_SUBTITLE_STYLE', '字幕样式无效。');
    const subtitleStyle = normalizeSubtitleStyle(subtitleStyleParsed.data);
    const graphicTrackCount = input.graphicTrackCount ?? 1;
    assert(
      Number.isInteger(graphicTrackCount) &&
        graphicTrackCount >= 1 &&
        graphicTrackCount <= MAX_GRAPHIC_TRACKS,
      'INVALID_TRACK_COUNT',
      '图文轨数量超出范围。',
    );
    const graphicFrame = outputFrame(input);
    const graphics = this.validGraphics(input.graphics, graphicTrackCount, video.projectId).map(
      (item) => withRelativeCanvasScale(item, graphicFrame),
    );
    const graphicLibrary = this.validGraphicLibrary(input.graphicLibrary, video.projectId).map(
      (item) => withRelativeCanvasScale(item, graphicFrame),
    );
    const notesParsed = z.array(noteSchema).max(100).optional().safeParse(input.notes);
    assert(notesParsed.success, 'INVALID_NOTES', '剪辑占位无效。');
    const notes = notesParsed.data ?? [];
    // 手动添加的空音轨：只接受配乐、音效，去重；有片段的音轨本来就会显示，不必记录。
    const audioTracksParsed = z
      .array(z.enum(['music', 'sfx']))
      .max(2)
      .optional()
      .safeParse(input.audioTracks);
    assert(audioTracksParsed.success, 'INVALID_TRACK', '音轨设置无效。');
    const audioTracks = [...new Set(audioTracksParsed.data ?? [])].filter(
      (track) => !clips.some((clip) => clip.track === track),
    );
    const hiddenTracksParsed = hiddenTracksSchema.safeParse(input.hiddenTracks);
    assert(hiddenTracksParsed.success, 'INVALID_HIDDEN_TRACKS', '轨道显示设置无效。');
    const hiddenTracks = hiddenTracksParsed.data?.length
      ? [...new Set(hiddenTracksParsed.data)]
      : undefined;
    const variantsParsed = z.array(variantSchema).max(10).optional().safeParse(input.variants);
    assert(variantsParsed.success, 'INVALID_VARIANTS', '多版式设置无效。');
    const normalizedVariants: EditVariant[] | undefined = variantsParsed.data?.length
      ? variantsParsed.data.map((variant) => {
          const variantCanvas = storedCanvas(variant.canvas);
          const variantSubtitleStyle = normalizeSubtitleStyle(variant.subtitleStyle);
          const variantTranslationStyle = normalizeSubtitleStyle(variant.translationStyle);
          const variantOverrides = variant.subtitleOverrides
            ?.map((item) => ({
              id: item.id,
              style: normalizeSubtitleStyle(item.style),
            }))
            .filter((item) => item.style);
          const variantHiddenTracks = variant.hiddenTracks?.length
            ? [...new Set(variant.hiddenTracks)]
            : undefined;
          return {
            id: variant.id,
            name: variant.name,
            ...(variantCanvas ? { canvas: variantCanvas } : {}),
            ...(variantSubtitleStyle ? { subtitleStyle: variantSubtitleStyle } : {}),
            ...(variantTranslationStyle ? { translationStyle: variantTranslationStyle } : {}),
            ...(variantOverrides?.length ? { subtitleOverrides: variantOverrides } : {}),
            ...(variant.graphicLayouts?.length ? { graphicLayouts: variant.graphicLayouts } : {}),
            ...(variantHiddenTracks?.length ? { hiddenTracks: variantHiddenTracks } : {}),
          };
        })
      : undefined;
    // 规格只能是已有快照或当前项目规格（前面已校验）。
    // 只有一条视频轨时不写 videoTrackCount、没有字幕或图文时不写对应字段，保持旧数据形态。
    const {
      videoTrackCount: _previousCount,
      subtitles: _previousSubtitles,
      graphics: _previousGraphics,
      audioTracks: _previousAudioTracks,
      graphicTrackCount: _previousGraphicTrackCount,
      graphicLibrary: _previousGraphicLibrary,
      notes: _previousNotes,
      subtitleStyle: _previousSubtitleStyle,
      translationTrack: _previousTranslationTrack,
      canvas: _previousCanvas,
      activeVariantId: _previousActiveVariantId,
      variants: _previousVariants,
      hiddenTracks: _previousHiddenTracks,
      ...oldFields
    } = old;
    const baseNextDocument: EditDocument = {
      ...oldFields,
      ...(canvas ? { canvas } : {}),
      ...(videoTrackCount > 1 ? { videoTrackCount } : {}),
      ...(subtitles.length ? { subtitles } : {}),
      ...(graphics.length ? { graphics } : {}),
      ...(audioTracks.length ? { audioTracks } : {}),
      ...(graphicTrackCount > 1 ? { graphicTrackCount } : {}),
      ...(graphicLibrary.length ? { graphicLibrary } : {}),
      ...(notes.length ? { notes } : {}),
      ...(subtitleStyle ? { subtitleStyle } : {}),
      ...(hiddenTracks?.length ? { hiddenTracks } : {}),
      ...(translationTrack
        ? {
            translationTrack: {
              language: translationTrack.language,
              style: normalizeSubtitleStyle(translationTrack.style),
            },
          }
        : {}),
      ...(normalizedVariants?.length
        ? {
            activeVariantId:
              typeof input.activeVariantId === 'string' &&
              normalizedVariants.some((item) => item.id === input.activeVariantId)
                ? input.activeVariantId
                : normalizedVariants[0].id,
            variants: normalizedVariants,
          }
        : {}),
      spec: input.spec,
      clips: normalized,
      sourceSignature:
        typeof input.sourceSignature === 'string' ? input.sourceSignature : old.sourceSignature,
    };
    const nextDocument = syncActiveVariant(baseNextDocument);
    const saved = this.db.put('edit', old.id, nextDocument, old.revision).data;
    const retained = new Set([
      ...graphicMediaIds([...graphics, ...graphicLibrary]),
      ...transitionMediaIds(normalized),
    ]);
    this.releaseGraphicFiles(
      [
        ...graphicMediaIds([...(old.graphics ?? []), ...(old.graphicLibrary ?? [])]),
        ...transitionMediaIds(old.clips),
      ].filter((id) => !retained.has(id)),
    );
    this.notify({ type: 'editing.updated', payload: { videoId: old.videoId } });
    return saved;
  }
  /** 图文：模板和颜色是已知值，时长不短于最短显示时长，每行出现时刻落在图文时长内。 */
  private validGraphics(
    input: unknown,
    graphicTrackCount: number,
    projectId: string,
  ): EditGraphic[] {
    if (input === undefined) return [];
    const parsed = z.array(graphicSchema).max(2000).safeParse(input);
    assert(parsed.success, 'INVALID_GRAPHIC', '图文内容无效。');
    const ids = new Set<string>();
    for (const graphic of parsed.data) {
      this.assertGraphicContent(graphic, projectId);
      assert(
        graphic.endUs - graphic.startUs >= MIN_GRAPHIC_US && graphic.endUs <= 6 * 3600 * 1e6,
        'INVALID_GRAPHIC',
        '图文的显示时长太短。',
      );
      assert(
        graphic.lines.every((line) => line.atUs < graphic.endUs - graphic.startUs),
        'INVALID_GRAPHIC',
        '图文的文字要在图文结束前出现。',
      );
      assert((graphic.track ?? 1) <= graphicTrackCount, 'INVALID_TRACK', '图文所在的轨道不存在。');
      assert(!ids.has(graphic.id), 'INVALID_GRAPHIC', '图文 id 重复。');
      ids.add(graphic.id);
    }
    return parsed.data as EditGraphic[];
  }
  /** 共享库立即保存快照，本集草稿及其撤销历史保持独立。 */
  shareGraphicAsset(input: { videoId: string; asset: GraphicAsset }): SharedGraphicAsset {
    const workspace = this.projects.workspace(input.videoId);
    const [asset] = this.validGraphicLibrary([input.asset], workspace.project.id);
    return this.db.put(
      'shared_graphic',
      randomUUID(),
      {
        projectId: workspace.project.id,
        asset: this.copyGraphicAsset(
          asset.canvas && asset.scale !== undefined
            ? withRelativeCanvasScale(asset, outputFrame(this.get(input.videoId).document))
            : asset,
        ),
      },
      0,
      workspace.project.id,
    ).data;
  }

  private sharedGraphicAsset(videoId: string, sharedId: string): SharedGraphicAsset {
    const workspace = this.projects.workspace(videoId);
    const shared = this.db.require<SharedGraphicAsset>('shared_graphic', sharedId);
    assert(
      shared.projectId === workspace.project.id,
      'PROJECT_MISMATCH',
      '图文素材不属于当前项目。',
    );
    return shared;
  }

  private upgradeSharedCanvas(shared: SharedGraphicAsset, asset: GraphicAsset) {
    if (!asset.canvas || !asset.image || asset.scale === undefined) return asset;
    // 旧共享快照只记了宽度比例。优先用快照文件所属集的成片画幅换算，
    // 源集已删除才退回项目规格。固定换算结果，后续复制不再依赖源集。
    const sourceId = this.db.require<MediaFile>('file', asset.image.fileId).owner?.videoId;
    const source = sourceId ? this.db.list<EditDocument>('edit', sourceId)[0] : undefined;
    const sourceSpec = sourceId ? this.db.get<Video>('video', sourceId)?.data.spec : undefined;
    const frame = source
      ? outputFrame(source)
      : (sourceSpec ?? this.db.require<Project>('project', shared.projectId).defaultSpec);
    const normalized = withRelativeCanvasScale(asset, frame);
    this.db.put(
      'shared_graphic',
      shared.id,
      { ...shared, asset: normalized },
      shared.revision,
      shared.projectId,
    );
    return normalized;
  }

  /** 返回独立素材供界面加入草稿，用户仍可撤销或放弃这次复制。 */
  copySharedGraphicAsset(input: {
    videoId: string;
    sharedId: string;
    sessionId?: string;
  }): GraphicAsset {
    const shared = this.sharedGraphicAsset(input.videoId, input.sharedId);
    const [snapshot] = this.validGraphicLibrary([shared.asset], shared.projectId);
    const asset = this.upgradeSharedCanvas(shared, snapshot);
    if (asset.image) {
      const ids = graphicMediaIds([asset]);
      if (input.sessionId)
        this.graphicDrafts.stage(
          input.videoId,
          input.sessionId,
          asset.image.fileId,
          ids.filter((id) => id !== asset.image!.fileId),
        );
      else for (const id of ids) this.retainGraphicMedia(shared.projectId, id);
    }
    return this.copyGraphicAsset(asset);
  }

  async copySharedImage(input: {
    videoId: string;
    versionId: string;
    sessionId?: string;
  }): Promise<GraphicAsset> {
    const video = this.db.require<Video>('video', input.videoId);
    const version = this.db.require<AssetVersion>('asset_version', input.versionId);
    const asset = this.db.require<Asset>('asset', version.assetId);
    assert(
      !video.deletedAt &&
        !asset.deletedAt &&
        !asset.videoId &&
        asset.type === 'other' &&
        version.projectId === video.projectId &&
        asset.projectId === video.projectId,
      'INVALID_SOURCE',
      '请选择当前项目共享的其他图片。',
    );
    const file = this.db.require<MediaFile>('file', version.fileId);
    assert(file.mime.startsWith('image/'), 'INVALID_MEDIA');
    const dimensions = await probeGraphicImage(this.media.resolve(file.id));
    // 探测尺寸期间版本可能已被删除，确认后再为剪辑草稿保留图片。
    const currentVersion = this.db.require<AssetVersion>('asset_version', version.id);
    const currentAsset = this.db.require<Asset>('asset', asset.id);
    const job = currentVersion.sourceJobId
      ? this.db.get<Job>('job', currentVersion.sourceJobId)?.data
      : undefined;
    assert(
      !currentAsset.deletedAt &&
        assetHistoryVersions(currentAsset, [currentVersion], job ? [job] : []).length,
      'INVALID_SOURCE',
      '请选择当前项目共享的其他图片。',
    );
    if (input.sessionId) this.graphicDrafts.stage(video.id, input.sessionId, file.id);
    else this.retainGraphicMedia(video.projectId, file.id);
    return {
      id: randomUUID(),
      origin: 'manual',
      template: 'image',
      lines: [],
      image: {
        fileId: file.id,
        ...dimensions,
        name: asset.name.slice(0, MAX_GRAPHIC_IMAGE_NAME_LENGTH),
      },
    };
  }

  private retainGraphicMedia(projectId: string, fileId: string) {
    // 已导入的图片可能还在未保存的剪辑里，保留到项目删除时再统一清理。
    const referenceId = `${projectId}:graphic-media:${fileId}`;
    if (!this.db.get('shared_graphic_media', referenceId))
      this.db.put('shared_graphic_media', referenceId, { projectId, fileId }, 0, projectId);
  }

  removeSharedGraphicAsset(input: { videoId: string; sharedId: string }): void {
    const shared = this.sharedGraphicAsset(input.videoId, input.sharedId);
    const paths = this.db.transaction(() => {
      this.db.remove('shared_graphic', shared.id);
      return removeOrphanedFiles(this.db, graphicMediaIds([shared.asset]));
    });
    void unlinkFiles(paths);
  }

  private copyGraphicAsset(asset: GraphicAsset): GraphicAsset {
    return {
      ...structuredClone(asset),
      id: randomUUID(),
      origin: 'manual',
      lines: asset.lines.map((line) => ({ ...structuredClone(line), id: randomUUID() })),
    };
  }

  /** 图文素材：外观规则与时间轴上的图文相同，id 不重复。 */
  private validGraphicLibrary(input: unknown, projectId: string): GraphicAsset[] {
    if (input === undefined) return [];
    const parsed = z.array(graphicAssetSchema).max(500).safeParse(input);
    assert(parsed.success, 'INVALID_GRAPHIC', '图文素材无效。');
    const ids = new Set<string>();
    for (const asset of parsed.data) {
      this.assertGraphicContent(asset, projectId);
      assert(!ids.has(asset.id), 'INVALID_GRAPHIC', '图文素材 id 重复。');
      ids.add(asset.id);
    }
    return parsed.data as GraphicAsset[];
  }
  // 文字图文至少有一行文字；图片图文必须引用一个存在的图片文件。
  private assertGraphicContent(content: GraphicContent, projectId: string) {
    assert(
      content.canvas || content.motion || content.scale === undefined || content.scale >= 0.05,
      'INVALID_GRAPHIC',
      '图文大小无效。',
    );
    assert(
      !(content.canvas && content.motion),
      'INVALID_GRAPHIC',
      '图文不能同时包含子画布和动态图文。',
    );
    if (content.canvas) {
      assert(
        content.template === 'image' &&
          content.image?.width === content.canvas.width &&
          content.image.height === content.canvas.height,
        'INVALID_GRAPHIC',
        '子画布与图文图片尺寸不符。',
      );
      this.validateCanvasSources(content.canvas, projectId);
    }
    if (content.motion) {
      assert(
        content.template === 'image' &&
          (!content.image ||
            (content.image.width === content.motion.width &&
              content.image.height === content.motion.height)),
        'INVALID_GRAPHIC',
        '动态图文与代表帧图片尺寸不符。',
      );
      this.validateMotionSources(content.motion, projectId);
    }
    if (content.template === 'image') {
      if (content.image) {
        this.validateGraphicImage(content.image.fileId, projectId);
      } else {
        assert(content.motion, 'INVALID_GRAPHIC', '图片图文缺少图片。');
      }
    } else
      assert(
        content.lines.some((line) => line.text.trim()),
        'INVALID_GRAPHIC',
        '图文至少要有一行文字。',
      );
  }
  /** 字幕必须有正向时长、id 不重复，时间不超过剪辑支持的最长时长。 */
  private validSubtitles(input: unknown) {
    if (input === undefined) return [];
    const parsed = z.array(subtitleSchema).max(10000).safeParse(input);
    assert(parsed.success, 'INVALID_SUBTITLE', '字幕内容无效。');
    const ids = new Set<string>();
    for (const subtitle of parsed.data) {
      assert(
        subtitle.endUs > subtitle.startUs && subtitle.endUs <= 6 * 3600 * 1e6,
        'INVALID_SUBTITLE',
        '字幕的结束时间必须晚于开始时间。',
      );
      assert(!ids.has(subtitle.id), 'INVALID_SUBTITLE', '字幕 id 重复。');
      ids.add(subtitle.id);
    }
    // 单条样式只保留有效的项，全部为空时去掉字段。
    return parsed.data.map(({ style, ...subtitle }) => {
      const own = normalizeSubtitleStyle(style);
      return own ? { ...subtitle, style: own } : subtitle;
    });
  }
  /**
   * 自动生成字幕：逐个识别 V1 片段裁剪范围内的原声，再按片段在时间轴上的位置放置。
   * 用界面上当前（可能未保存）的片段排列，结果交回界面写进字幕轨，可撤销。
   * 识别结果按「素材文件 + 裁剪范围 + 识别模型」缓存；某一段失败时跳过它，最后汇总。
   * 上层视频轨和音轨不参与识别：配乐和音效不是台词。
   * onProgress 供后台调用方（外部 agent）读取进度，与推送给界面的 editing.subtitles 事件内容相同。
   */
  async transcribe(
    input: { videoId: string; clips: EditClip[]; secondLanguage?: string },
    onProgress?: (progress: SubtitleProgress) => void,
  ) {
    const report = (progress: SubtitleProgress) => {
      this.notify({ type: 'editing.subtitles', payload: { videoId: input.videoId, ...progress } });
      onProgress?.(progress);
    };
    const workspace = this.projects.workspace(input.videoId);
    assert(
      this.recognition,
      'SUBTITLE_MODEL_MISSING',
      '还没有字幕识别模型，请先在“设置 → 字幕识别”中下载或选择模型文件。',
    );
    const language = translationLanguageSchema.optional().safeParse(input.secondLanguage);
    assert(language.success, 'INVALID_LANGUAGE', '请选择第二行字幕的语言。');
    const secondLanguage = language.data;
    const translate =
      secondLanguage &&
      this.recognition.translator?.(workspace.project, input.videoId, secondLanguage);
    assert(
      !secondLanguage || translate,
      'MODEL_NOT_CONFIGURED',
      '双语字幕需要文本模型，请在设置中配置。',
    );
    const paddingMs = this.recognition.paddingMs?.() ?? 0;
    const clips = z.array(clipSchema).max(1000).parse(input.clips);
    const sources = this.db.list<EditSource>('edit_source', input.videoId);
    // 占位块没有声音，跳过；按含占位块的时间轴定位，字幕时间才与画面一致。
    const mainClips = positionedClips(clips).filter(
      (clip) => clip.track === 'video' && !isNoteClip(clip),
    );
    const recognizer = await this.recognition.recognizer(() =>
      report({ phase: 'model', done: 0, total: mainClips.length }),
    );
    const subtitles: EditSubtitle[] = [];
    const failures: { title: string; message: string }[] = [];
    const progress = (done: number) => report({ done, total: mainClips.length });
    progress(0);
    for (const [index, clip] of mainClips.entries()) {
      const source = sources.find((item) => item.id === clip.sourceId);
      assert(source, 'INVALID_SOURCE', '素材不属于当前视频。');
      if (source.hasAudio) {
        const cacheId = createHash('sha256')
          .update(
            JSON.stringify([
              source.fileId,
              clip.inUs,
              clip.outUs,
              recognizer.cacheKey,
              TRANSCRIPT_CACHE_VERSION,
            ]),
          )
          .digest('hex');
        let cues = this.db.get<{ cues: TranscriptCue[] }>('subtitle_transcript', cacheId)?.data
          .cues;
        if (!cues?.length) {
          try {
            cues = await recognizer.transcribe({
              path: this.media.resolve(source.fileId),
              inUs: clip.inUs,
              outUs: clip.outUs,
              logContext: {
                videoId: input.videoId,
                videoTitle: workspace.video.title,
                segmentId: source.segmentId,
                segmentTitle: source.title,
              },
            });
            // 空结果可能是漏识别，不缓存它，用户重试时才会真正重新处理。
            if (cues.length) this.db.put('subtitle_transcript', cacheId, { cues });
          } catch (error) {
            failures.push({
              title: source.title,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
        for (const placed of placeTranscript(clip, cues ?? [], paddingMs))
          subtitles.push({ id: randomUUID(), ...placed });
      }
      progress(index + 1);
    }
    if (secondLanguage && translate && subtitles.length) {
      const translated = await translateSubtitles(subtitles, translate, (done) =>
        report({ phase: 'translation', done, total: subtitles.length }),
      );
      return { subtitles: translated, translationTrack: { language: secondLanguage }, failures };
    }
    return { subtitles, failures };
  }
  /**
   * 从剧本提取图文素材：读出最新剧本里的图文标记（写法见 parseScriptGraphicMarkers），
   * 每个标记变成素材栏「图文」页里的一个素材，附出处提示；不放到时间轴上，由用户拖入。
   * 结果交回界面合并进素材库（替换之前从剧本提取的素材），保存后生效。
   */
  scriptGraphicAssets(input: { videoId: string }): { assets: GraphicAsset[] } {
    this.projects.workspace(input.videoId);
    const script = this.db
      .list<StageRevision>('stage', input.videoId)
      .filter((revision) => revision.stage === 'script')
      .at(-1)?.content;
    assert(
      typeof script === 'string' && script.trim(),
      'SCRIPT_MISSING',
      '这个视频还没有剧本，无法从剧本提取图文。',
    );
    // 正文里的图文标记，加上“生成 B-roll”给各 B-roll 段附带的图文（出处写“类型 · 标题”）。
    const bRollGraphics = this.db
      .list<BoardShot>('board_shot', input.videoId)
      .filter((shot) => shot.active && shot.bRollKey && shot.graphic)
      .sort((first, second) => first.order - second.order)
      .map((shot) => {
        const kind = shot.bRollKey!.split('：')[0];
        const hint = shot.title.startsWith(kind) ? shot.title : `${kind} · ${shot.title}`;
        return { ...shot.graphic!, hint };
      });
    const markers = [...parseScriptGraphicMarkers(storyText(script)), ...bRollGraphics];
    const assets = markers.map((marker) => ({
      id: randomUUID(),
      origin: 'script' as const,
      hint: marker.hint || undefined,
      template: marker.template,
      lines: marker.lines.map((text, index) => ({
        id: randomUUID(),
        text,
        // 文字卡的第二行起，每行比上一行晚 1 秒出现，和样片的逐条弹出一致。
        atUs: marker.template === 'card' ? index * 1_000_000 : 0,
      })),
    }));
    return { assets };
  }
  private validateGraphicImage(fileId: string, projectId: string) {
    const file = this.db.require<MediaFile>('file', fileId);
    assert(
      file.mime.startsWith('image/') &&
        (!file.owner?.projectId || file.owner.projectId === projectId),
      'INVALID_MEDIA',
      '请选择当前项目可用的图片。',
    );
    this.media.resolve(fileId);
  }
  private validateCanvasSources(canvas: GraphicCanvas, projectId: string) {
    const sourceIds = new Set(
      canvas.layers.flatMap((layer) => (layer.kind === 'image' ? [layer.fileId] : [])),
    );
    for (const fileId of sourceIds) this.validateGraphicImage(fileId, projectId);
    return [...sourceIds];
  }
  private validateMotionVideo(fileId: string, projectId: string) {
    const file = this.db.require<MediaFile>('file', fileId);
    assert(
      file.mime.startsWith('video/') &&
        (!file.owner?.projectId || file.owner.projectId === projectId),
      'INVALID_MEDIA',
      '请选择当前项目可用的动态图文视频。',
    );
    this.media.resolve(fileId);
  }
  private validateMotionSources(motion: GraphicMotion, projectId: string) {
    const sourceIds = new Set(Object.values(motion.assets ?? {}));
    for (const fileId of sourceIds) this.validateGraphicImage(fileId, projectId);
    if (motion.videoFileId) this.validateMotionVideo(motion.videoFileId, projectId);
    return [...sourceIds];
  }
  /** 保存动态图文的透明 WebM 视频与代表帧 PNG 缩略图。 */
  async saveGraphicMotion(input: {
    videoId: string;
    motion: GraphicMotion;
    videoPath: string;
    posterDataUrl: string;
    sessionId?: string;
  }) {
    const video = this.db.require<Video>('video', input.videoId);
    assert(!video.deletedAt, 'NOT_FOUND');
    const motion = graphicMotionSchema.parse(input.motion);
    const sourceIds = this.validateMotionSources(
      { ...motion, videoFileId: undefined },
      video.projectId,
    );
    const prefix = 'data:image/png;base64,';
    assert(
      typeof input.posterDataUrl === 'string' &&
        input.posterDataUrl.startsWith(prefix) &&
        input.posterDataUrl.length < 32 * 1024 * 1024,
      'INVALID_MEDIA',
    );
    const png = Buffer.from(input.posterDataUrl.slice(prefix.length), 'base64');
    assert(
      png.length >= 33 &&
        png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        png.toString('ascii', 12, 16) === 'IHDR' &&
        png.readUInt32BE(16) === motion.width &&
        png.readUInt32BE(20) === motion.height,
      'INVALID_MEDIA',
      '动态图文代表帧尺寸不符。',
    );
    assert(input.videoPath, 'INVALID_PATH', '缺少动态图文视频文件。');
    const owner = this.media.owner({ videoId: video.id });
    const posterFile = await this.media.writeBuffer(png, '.png', owner);
    const videoFile = await this.media.importFile(input.videoPath, owner);
    this.graphicDrafts.stage(video.id, input.sessionId, posterFile.id, [
      ...sourceIds,
      videoFile.id,
    ]);
    return {
      image: {
        fileId: posterFile.id,
        name: motion.name,
        width: motion.width,
        height: motion.height,
      },
      videoFileId: videoFile.id,
    };
  }
  /** 保存子画布的透明快照。成片使用这个版本，源图层随图文保留供下次编辑。 */
  async saveGraphicCanvas(input: {
    videoId: string;
    canvas: GraphicCanvas;
    dataUrl: string;
    sessionId?: string;
  }) {
    const video = this.db.require<Video>('video', input.videoId);
    assert(!video.deletedAt, 'NOT_FOUND');
    const canvas = graphicCanvasSchema.parse(input.canvas);
    const sourceIds = this.validateCanvasSources(canvas, video.projectId);
    const prefix = 'data:image/png;base64,';
    assert(
      typeof input.dataUrl === 'string' &&
        input.dataUrl.startsWith(prefix) &&
        input.dataUrl.length < 32 * 1024 * 1024,
      'INVALID_MEDIA',
    );
    const png = Buffer.from(input.dataUrl.slice(prefix.length), 'base64');
    assert(
      png.length >= 33 &&
        png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        png.toString('ascii', 12, 16) === 'IHDR' &&
        png.readUInt32BE(16) === canvas.width &&
        png.readUInt32BE(20) === canvas.height,
      'INVALID_MEDIA',
      '子画布图片尺寸不符。',
    );
    const file = await this.media.writeBuffer(png, '.png', this.media.owner({ videoId: video.id }));
    this.graphicDrafts.stage(video.id, input.sessionId, file.id, sourceIds);
    return { fileId: file.id, name: canvas.name, width: canvas.width, height: canvas.height };
  }

  /** 把图片复制到媒体库，按显示方向记录宽高，供图文和子画布共用。 */
  async importGraphicImage(input: { videoId: string; path?: string; sessionId?: string }) {
    this.projects.workspace(input.videoId);
    assert(input.path, 'INVALID_PATH');
    const dimensions = await probeGraphicImage(input.path).catch(() => undefined);
    assert(dimensions, 'INVALID_MEDIA', '无法读取图片，请选择 PNG、JPG、WebP、GIF 或 APNG 图片。');
    const file = await this.media.importFile(
      input.path,
      this.media.owner({ videoId: input.videoId }),
    );
    if (input.sessionId) this.graphicDrafts.stage(input.videoId, input.sessionId, file.id);
    return { fileId: file.id, ...dimensions, name: basename(input.path) };
  }
  /** 版本选择弹窗加入素材栏，或把手动加入的素材移出素材栏；只改显示标记，不删除生成结果。 */
  setInLibrary(input: { videoId: string; sourceIds: string[]; inLibrary: boolean }) {
    const sourceIds = z.array(z.string().min(1)).max(1000).parse(input.sourceIds);
    assert(typeof input.inLibrary === 'boolean', 'INVALID_INPUT');
    // 先全部校验再写入，避免部分素材已改、部分报错。
    const sources = sourceIds.map((sourceId) => {
      const source = this.db.require<EditSource>('edit_source', sourceId);
      assert(source.videoId === input.videoId, 'INVALID_SOURCE', '素材不属于当前视频。');
      return source;
    });
    for (const source of sources)
      this.db.put(
        'edit_source',
        source.id,
        { ...source, inLibrary: input.inLibrary },
        source.revision,
      );
    this.notify({ type: 'editing.updated', payload: { videoId: input.videoId } });
  }
  waveform(input: { sourceId: string }) {
    const pending = this.waveforms.get(input.sourceId);
    if (pending) return pending;
    const task = this.createWaveform(input.sourceId).finally(() =>
      this.waveforms.delete(input.sourceId),
    );
    this.waveforms.set(input.sourceId, task);
    return task;
  }
  /**
   * 转场音效（嗖、叮）：用 ffmpeg 合成，没有版权问题；首次使用时生成并缓存，返回媒体文件 id。
   */
  transitionSounds(): Promise<Record<TransitionSound, string>> {
    // 打开剪辑页和导出可能同时请求，共用同一次生成，避免重复写入。
    this.soundTask ??= this.createTransitionSounds().finally(() => {
      this.soundTask = undefined;
    });
    return this.soundTask;
  }
  private soundTask?: Promise<Record<TransitionSound, string>>;
  private async createTransitionSounds(): Promise<Record<TransitionSound, string>> {
    const result = {} as Record<TransitionSound, string>;
    for (const [name, filter] of Object.entries(TRANSITION_SOUND_FILTERS) as [
      TransitionSound,
      string,
    ][]) {
      const key = `transition-sound-${name}`;
      const cached = this.db.get<{ fileId: string }>('edit_sound', key);
      if (cached) {
        try {
          this.media.resolve(cached.data.fileId);
          result[name] = cached.data.fileId;
          continue;
        } catch {}
      }
      await mkdir(this.media.root, { recursive: true });
      const path = join(this.media.root, randomUUID() + '.wav');
      try {
        await runMediaTool(resolveToolPath('ffmpeg'), [
          '-y',
          '-filter_complex',
          filter,
          '-map',
          '[out]',
          path,
        ]);
        const file = await this.media.register(path, undefined, { category: '缓存' });
        this.db.put('edit_sound', key, { fileId: file.id }, cached?.revision ?? 0);
        result[name] = file.id;
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    }
    return result;
  }
  /**
   * 遮罩图（灰度 PNG，白色为保留）：用 ffmpeg 的 geq 按公式画出，预览（小图）和导出（成片尺寸）共用同一公式。
   * 同样的参数和尺寸只生成一次；同时请求同一张时共用一次生成。
   */
  maskImage(input: { mask: ClipMask; width: number; height: number }): Promise<string> {
    const width = Math.max(2, Math.round(input.width / 2) * 2);
    const height = Math.max(2, Math.round(input.height / 2) * 2);
    const mask = normalizeMask(input.mask);
    const key = `mask-${createHash('sha256')
      .update(JSON.stringify({ mask: maskShapeKey(mask), width, height }))
      .digest('hex')
      .slice(0, 24)}`;
    const pending = this.maskTasks.get(key);
    if (pending) return pending;
    const task = this.createMaskImage(key, mask, width, height).finally(() =>
      this.maskTasks.delete(key),
    );
    this.maskTasks.set(key, task);
    return task;
  }
  private maskTasks = new Map<string, Promise<string>>();
  private async createMaskImage(key: string, mask: ClipMask, width: number, height: number) {
    const cached = this.db.get<{ fileId: string }>('edit_mask', key);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return cached.data.fileId;
      } catch {}
    }
    await mkdir(this.media.root, { recursive: true });
    const path = join(this.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=black:s=${width}x${height}:d=1`,
        '-vf',
        `format=gray,geq=lum='${maskExpression(mask, { width, height })}'`,
        '-frames:v',
        '1',
        path,
      ]);
      const file = await this.media.register(path, undefined, { category: '缓存' });
      this.db.put('edit_mask', key, { fileId: file.id }, cached?.revision ?? 0);
      return file.id;
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  }
  private async createWaveform(sourceId: string) {
    const source = this.db.require<EditSource>('edit_source', sourceId);
    assert(source.kind === 'audio', 'INVALID_MEDIA');
    const cached = this.db.get<{ fileId: string }>('edit_waveform', `waveform-${sourceId}`);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return cached.data;
      } catch {}
    }
    await mkdir(this.media.root, { recursive: true });
    const path = join(this.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-i',
        this.media.resolve(source.fileId),
        '-filter_complex',
        'aformat=channel_layouts=mono,showwavespic=s=1200x64:colors=0x65b881',
        '-frames:v',
        '1',
        path,
      ]);
      const file = await this.media.register(path, undefined, { category: '缓存' });
      return this.db.put('edit_waveform', `waveform-${sourceId}`, { fileId: file.id }).data;
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  }
  async import(input: { videoId: string; path?: string; kind: 'video' | 'audio'; title?: string }) {
    this.projects.workspace(input.videoId);
    assert(input.path, 'INVALID_PATH');
    assert(input.kind === 'video' || input.kind === 'audio', 'INVALID_MEDIA');
    let durationUs: number, hasAudio: boolean;
    if (input.kind === 'video') {
      const info = await probeMedia(input.path);
      durationUs = Math.round(info.durationSeconds * 1e6);
      hasAudio = info.hasAudio;
    } else {
      const data = JSON.parse(
        await runMediaTool(resolveToolPath('ffprobe'), [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-of',
          'json',
          input.path,
        ]),
      );
      assert(
        data.streams?.some((s: any) => s.codec_type === 'audio'),
        'INVALID_MEDIA',
        '请选择包含音频的文件。',
      );
      durationUs = Math.round(Number(data.format?.duration) * 1e6);
      hasAudio = true;
    }
    assert(
      Number.isSafeInteger(durationUs) && durationUs > 0,
      'INVALID_MEDIA',
      '素材时长不可读取。',
    );
    const file = await this.media.importFile(
      input.path,
      this.media.owner({ videoId: input.videoId }),
    );
    const fileName = basename(input.path);
    const explicitTitle = input.title?.trim().slice(0, 100) || undefined;
    const resolvedTitle =
      explicitTitle ?? (input.kind === 'audio' ? this.resolveKnownMediaTitle(fileName) : undefined);
    return this.db.put(
      'edit_source',
      randomUUID(),
      {
        videoId: input.videoId,
        fileId: file.id,
        title: resolvedTitle ?? fileName,
        fileName,
        ...(resolvedTitle ? { customTitle: resolvedTitle } : {}),
        kind: input.kind,
        durationUs,
        hasAudio,
        defaultInUs: 0,
        defaultOutUs: durationUs,
      },
      0,
      input.videoId,
    ).data as EditSource;
  }

  /**
   * 重命名本集本地导入的剪辑素材（如配乐、音效）；
   * 传入空字符串时清除自定义名称，回退显示原始文件名。
   */
  renameSource(input: { videoId: string; sourceId: string; title: string }): EditSource {
    const parsedTitle = z.string().trim().max(100, '名称不能超过 100 字。').parse(input.title);
    const source = this.db.require<EditSource>('edit_source', input.sourceId);
    assert(source.videoId === input.videoId, 'INVALID_SOURCE', '素材不属于当前视频。');
    assert(
      !source.segmentId && !source.sharedAssetId,
      'INVALID_SOURCE',
      '只有本地导入的剪辑素材可以直接重命名。',
    );
    const fileName = source.fileName ?? source.title;
    const { customTitle: _previousCustomTitle, ...rest } = source;
    const updated = this.db.put(
      'edit_source',
      source.id,
      {
        ...rest,
        fileName,
        title: parsedTitle || fileName,
        ...(parsedTitle ? { customTitle: parsedTitle } : {}),
      },
      source.revision,
      input.videoId,
    ).data as EditSource;
    this.notify({ type: 'editing.updated', payload: { videoId: input.videoId } });
    return updated;
  }

  /**
   * 彻底删除本集剪辑中导入的音频素材（不删除分镜生成结果；仍被时间轴引用的素材拒绝删除）。
   * 对应媒体文件若不再被任何记录引用，会连同波形缓存与磁盘文件一起清理；仍被其他位置引用时保留文件。
   */
  async removeSource(input: { videoId: string; sourceId: string }) {
    const paths = this.db.transaction(() => {
      const source = this.db.require<EditSource>('edit_source', input.sourceId);
      assert(source.videoId === input.videoId, 'INVALID_SOURCE', '素材不属于当前视频。');
      assert(
        source.kind === 'audio' && !source.segmentId && !source.resultId,
        'INVALID_SOURCE',
        '只能删除剪辑中导入的音频素材。',
      );
      const runningOutput = this.db
        .list<EditOutput>('edit_output', input.videoId)
        .some((output) => output.status === 'running');
      assert(!runningOutput, 'BUSY', '成片或预览正在处理中，请等待结束后再删除素材。');
      const document = this.db.list<EditDocument>('edit', input.videoId)[0];
      const usedInTimeline = document?.clips.some((clip) => clip.sourceId === source.id);
      assert(
        !usedInTimeline,
        'SOURCE_IN_USE',
        '该音频仍在已保存的时间轴上使用，请先从时间轴删除对应片段并保存后再删除。',
      );
      const owned = this.db.subtree(source.id);
      return removeRecordsAndOrphans(
        this.db,
        owned,
        '该素材仍有任务正在处理，请等待结束后再删除。',
      );
    });
    const result = await unlinkFiles(paths);
    this.notify({ type: 'editing.updated', payload: { videoId: input.videoId } });
    return { videoId: input.videoId, sourceId: input.sourceId, ...result };
  }

  /**
   * 若导入的音频文件名是应用媒体库内的 UUID（如音乐制作工具生成的音频），
   * 自动读取对应任务或共享素材的名称，避免时间轴直接显示一串 UUID 文件名。
   */
  private resolveKnownMediaTitle(fileName: string): string | undefined {
    const stem = basename(fileName, extname(fileName));
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stem)) {
      return undefined;
    }
    const result = this.db
      .list<GenerationResult>('result')
      .find((item) => item.fileId.toLowerCase() === stem.toLowerCase());
    if (result?.jobId) {
      const job = this.db.get<Job>('job', result.jobId)?.data;
      const toolTitle = job?.snapshot?.tool?.title?.trim();
      if (toolTitle) return toolTitle;
    }
    const version = this.db
      .list<AssetVersion>('asset_version')
      .find((item) => item.fileId.toLowerCase() === stem.toLowerCase());
    if (version?.assetId) {
      const asset = this.db.get<Asset>('asset', version.assetId)?.data;
      const assetName = !asset?.deletedAt ? asset?.name?.trim() : undefined;
      if (assetName) return assetName;
    }
    return undefined;
  }

  /**
   * 在当前视频的剪辑工程中引用项目共享 BGM / 音效素材。
   * 直接指向共享素材已保存的媒体文件（不复制磁盘文件）；同素材同文件已建立来源时直接复用。
   */
  async useSharedAudio(input: {
    videoId: string;
    assetId: string;
    versionId?: string;
  }): Promise<EditSource> {
    const { project } = this.projects.workspace(input.videoId);
    const asset = this.db.require<Asset>('asset', input.assetId);
    assert(
      !asset.deletedAt &&
        !asset.videoId &&
        asset.projectId === project.id &&
        isAudioMediaAsset(asset),
      'INVALID_ASSET',
      '请选择本项目可用的共享 BGM 或音效素材。',
    );
    const targetVersionId = input.versionId ?? asset.adoptedVersionId;
    assert(targetVersionId, 'AUDIO_NOT_READY', '该音频素材还没有可使用的版本。');
    const version = this.db.require<AssetVersion>('asset_version', targetVersionId);
    assert(
      version.assetId === asset.id && version.projectId === project.id,
      'INVALID_SOURCE',
      '指定的版本不属于该音频素材。',
    );
    const file = this.db.require<MediaFile>('file', version.fileId);
    const existing = this.db
      .list<EditSource>('edit_source', input.videoId)
      .find(
        (source) =>
          source.kind === 'audio' && source.fileId === file.id && source.sharedAssetId === asset.id,
      );
    if (existing) {
      if (
        existing.title === asset.name &&
        existing.sharedAssetVersionId === version.id &&
        existing.audioCategory === asset.type &&
        existing.inLibrary === true
      )
        return existing;
      return this.db.put(
        'edit_source',
        existing.id,
        {
          ...existing,
          title: asset.name,
          sharedAssetVersionId: version.id,
          audioCategory: asset.type,
          inLibrary: true,
        },
        existing.revision,
        input.videoId,
      ).data as EditSource;
    }
    const durationSeconds =
      version.durationSeconds && version.durationSeconds > 0
        ? version.durationSeconds
        : (await probeAudioSource(this.media.resolve(file.id))).durationSeconds;
    const durationUs = Math.round(durationSeconds * 1e6);
    assert(
      Number.isSafeInteger(durationUs) && durationUs > 0,
      'INVALID_MEDIA',
      '音频素材时长不可读取。',
    );
    return this.db.put(
      'edit_source',
      randomUUID(),
      {
        videoId: input.videoId,
        fileId: file.id,
        title: asset.name,
        kind: 'audio',
        durationUs,
        hasAudio: true,
        sharedAssetId: asset.id,
        sharedAssetVersionId: version.id,
        audioCategory: asset.type,
        defaultInUs: 0,
        defaultOutUs: durationUs,
        inLibrary: true,
      },
      0,
      input.videoId,
    ).data as EditSource;
  }

  /** 列出项目内已有可用版本的共享 BGM 与音效，供剪辑素材栏与外部 agent 直接选用。 */
  private listSharedAudioAssets(projectId: string): SharedAudioAsset[] {
    const assets = this.db.list<Asset>('asset', projectId);
    const items: SharedAudioAsset[] = [];
    for (const asset of assets) {
      if (asset.deletedAt || asset.videoId || !isAudioMediaAsset(asset) || !asset.adoptedVersionId)
        continue;
      const version = this.db.get<AssetVersion>('asset_version', asset.adoptedVersionId)?.data;
      if (!version || version.assetId !== asset.id) continue;
      const file = this.db.get<MediaFile>('file', version.fileId)?.data;
      const durationUs = Math.round((version.durationSeconds ?? 0) * 1e6);
      if (!file || durationUs <= 0) continue;
      items.push({
        assetId: asset.id,
        versionId: version.id,
        fileId: file.id,
        type: asset.type,
        name: asset.name,
        ...(asset.description?.trim() ? { description: asset.description.trim() } : {}),
        durationUs,
      });
    }
    return items.sort((left, right) => {
      if (left.type !== right.type) return left.type === 'bgm' ? -1 : 1;
      return left.name.localeCompare(right.name, 'zh-CN');
    });
  }
  /** 单独导出字幕，不创建成片记录，也不更改剪辑工程。 */
  async exportSubtitles(input: { videoId: string; expectedRevision: number }) {
    const state = this.get(input.videoId);
    assert(
      state.document.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '剪辑已更新，请保存后重试。',
    );
    // 与成片导出共用占位移除规则，避免字幕文件相对视频错位。
    const document = withoutNoteClips(state.document);
    const content = buildSrt(document.subtitles ?? [], programDuration(document.clips));
    assert(content, 'EMPTY_SUBTITLES', '成片时间范围内没有可导出的字幕。');
    const file = await this.media.writeBuffer(Buffer.from(content, 'utf8'), '.srt', {
      ...this.media.owner({ videoId: input.videoId }),
      category: '成片',
    });
    return { fileId: file.id };
  }

  /**
   * subtitleLayouts 是界面量好的圆角字幕排版；缺少时背景退回直角框。
   * includeSubtitles 只影响本次合成副本，图文轨与原字幕轨保持不变。
   */
  render(input: {
    videoId: string;
    expectedRevision: number;
    purpose: 'preview' | 'export';
    includeSubtitles?: boolean;
    subtitleLayouts?: Record<string, SubtitleLayout>;
    variantId?: string;
  }) {
    assert(input.purpose === 'preview' || input.purpose === 'export', 'INVALID_PURPOSE');
    assert(
      input.includeSubtitles === undefined || typeof input.includeSubtitles === 'boolean',
      'INVALID_SUBTITLE_OPTION',
    );
    const includeSubtitles = input.includeSubtitles ?? true;
    const layoutsParsed = subtitleLayoutsSchema.safeParse(input.subtitleLayouts);
    assert(layoutsParsed.success, 'INVALID_SUBTITLE_LAYOUT', '字幕排版无效。');
    const subtitleLayouts = layoutsParsed.data ?? {};
    const state = this.get(input.videoId);
    assert(
      state.document.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '剪辑已更新，请保存后重试。',
    );
    const targetVariantId =
      input.variantId ??
      (state.document.variants?.length ? state.document.activeVariantId : undefined);
    assert(
      !targetVariantId ||
        state.document.variants?.some((variant) => variant.id === targetVariantId),
      'INVALID_VARIANT',
      '指定的成片版式不存在。',
    );
    const variantDoc = variantDocumentForRender(state.document, targetVariantId);
    const targetSignature = editSignature(variantDoc);
    // 没放素材的占位块只是提醒，成片里跳过，后面的内容随之前移；不可视轨道不参与画面/字幕/图文渲染。
    const doc = withoutHiddenTracks(withoutNoteClips(variantDoc));
    assert(editDuration(doc.clips) > 0, 'EMPTY_EDIT', '请先添加视频片段。');
    const cached = state.outputs.find(
      (o) =>
        o.signature === targetSignature &&
        o.purpose === input.purpose &&
        (o.includeSubtitles ?? true) === includeSubtitles &&
        ['running', 'succeeded'].includes(o.status),
    );
    if (cached) {
      if (cached.fileId) this.media.resolve(cached.fileId);
      return cached;
    }
    assert(
      !state.outputs.some((o) => o.status === 'running'),
      'JOB_ACTIVE',
      '已有预览或成片正在处理。',
    );
    const output = this.db.put(
      'edit_output',
      randomUUID(),
      {
        videoId: doc.videoId,
        editId: doc.id,
        editRevision: doc.revision,
        signature: targetSignature,
        ...(targetVariantId ? { variantId: targetVariantId } : {}),
        purpose: input.purpose,
        includeSubtitles,
        status: 'running' as const,
        graphicFileIds: [...graphicMediaIds(doc.graphics ?? []), ...transitionMediaIds(doc.clips)],
      },
      0,
      doc.videoId,
    ).data;
    const renderDocument = structuredClone(doc);
    if (!includeSubtitles) renderDocument.subtitles = [];
    void this.execute(renderDocument, state.sources, output, subtitleLayouts).catch(() => {});
    return output;
  }
  /** 取消正在处理的预览或成片：中止 ffmpeg，输出记为已取消，临时文件随之删除。 */
  cancelRender(input: { videoId: string; outputId: string }) {
    const output = this.db.require<EditOutput>('edit_output', input.outputId);
    assert(output.videoId === input.videoId, 'VIDEO_MISMATCH');
    const render = this.renders.get(output.id);
    if (output.status !== 'running' || !render) return output;
    render.controller.abort();
    return output;
  }
  private async execute(
    doc: EditDocument,
    sources: EditSource[],
    output: EditOutput,
    subtitleLayouts: Record<string, SubtitleLayout> = {},
  ) {
    const update = (patch: Partial<EditOutput>) => {
      const old = this.db.require<EditOutput>('edit_output', output.id);
      this.db.put(
        'edit_output',
        old.id,
        { ...old, ...patch, graphicFileIds: undefined },
        old.revision,
      );
      this.releaseGraphicFiles(old.graphicFileIds ?? []);
      this.notify({ type: 'editing.updated', payload: { videoId: doc.videoId } });
    };
    const render = { controller: new AbortController(), progress: 0 };
    this.renders.set(output.id, render);
    const { signal } = render.controller;
    let path = '';
    let subtitleFile = '';
    const apngInputs = new Map<string, string>();
    const temporaryImages: string[] = [];
    try {
      // 成片时长包含超出 V1 结尾的上层片段；V1 之后用黑场和静音补齐，上层画面叠在黑场上。
      const duration = programDuration(doc.clips) / 1e6,
        mainLength = editDuration(doc.clips) / 1e6,
        padLength = duration - mainLength,
        clips = positionedClips(doc.clips),
        videos = clips.filter((c) => c.track === 'video'),
        audio = clips.filter((c) => !isVideoTrack(c.track) && c.startUs / 1e6 < duration),
        args = ['-y', '-copyts'];
      // 上层片段：开始时间早于成片结尾才参与合成；按 V2、V3 的顺序叠加，同轨按开始时间。
      const overlays = clips
        .filter((c) => isOverlayTrack(c.track) && c.startUs / 1e6 < duration)
        .sort(
          (left, right) =>
            videoTrackNumber(left.track) - videoTrackNumber(right.track) ||
            left.startUs - right.startUs,
        );
      const ordered = [...videos, ...overlays, ...audio];
      const media = await Promise.all(
        ordered.map(async (c) => {
          const s = sources.find((s) => s.id === c.sourceId)!;
          const path = this.media.resolve(s.fileId);
          return { source: s, path, info: s.kind === 'video' ? await probeMedia(path) : undefined };
        }),
      );
      for (const m of media) args.push('-i', m.path);
      // 转场：V1 接缝上的效果和音效。音效作为额外输入，排在素材之后。
      const windows = transitionWindows(doc.clips);
      const soundWindows = windows.filter((window) => window.sound && window.atUs / 1e6 < duration);
      const soundFiles = soundWindows.length ? await this.transitionSounds() : undefined;
      for (const window of soundWindows)
        args.push('-i', this.media.resolve(soundFiles![window.sound!]));
      const videoFrame = doc.canvas ? evenFrame(doc.spec) : doc.spec;
      const { width, height } = videoFrame;
      const fps = doc.spec.fps;
      const hideMainVideo = doc.hiddenTracks?.includes('video') ?? false;
      // 遮罩和转场先在视频轨区域合成，再随整个画面放入输出画布。
      const maskedClips = [...(hideMainVideo ? [] : videos), ...overlays].filter(
        (clip) => clip.mask,
      );
      const maskInputs = new Map<string, number>();
      for (const [index, clip] of maskedClips.entries()) {
        const fileId = await this.maskImage({
          mask: clip.mask!,
          width,
          height,
        });
        args.push('-loop', '1', '-framerate', String(doc.spec.fps), '-t', String(duration), '-i');
        args.push(this.media.resolve(fileId));
        maskInputs.set(clip.id, media.length + soundWindows.length + index);
      }
      const filters: string[] = [];
      // 与制作画幅比例接近的素材铺满裁边，其余整幅补黑边。
      const fitFilter = (index: number) =>
        frameFitFilter(frameFit(media[index].info, doc.spec), width, height);
      videos.forEach((c, i) => {
        const start = c.inUs / 1e6,
          end = c.outUs / 1e6,
          speed = clipSpeed(c),
          frames = Math.round((clipLengthUs(c) / 1e6) * fps),
          length = frames / fps;
        // 变速：画面时间戳除以速度；声音先截到素材出点再变速，避免把整段素材都送进 atempo。
        const audioRange = speed === 1 ? 'atrim=start=0' : `atrim=start=0:end=${end - start}`;
        const transition = clipTransitionFilters({
          before: i > 0 ? windows.find((window) => window.clipId === videos[i - 1].id) : undefined,
          after: windows.find((window) => window.clipId === c.id),
          lengthSeconds: length,
          fps,
          width,
          height,
        });
        if (hideMainVideo) {
          filters.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${length},setsar=1[v${i}]`);
        } else {
          filters.push(
            `[${i}:v]setpts=PTS-STARTPTS,trim=start=${start}:end=${end},${speedPts(speed)},${fitFilter(i)},setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames},setpts=N/(${fps}*TB)${transition.video}${maskInputs.has(c.id) ? `[vm${i}]` : `[v${i}]`}`,
          );
          // V1 带遮罩：形状外透明，叠到遮罩底色上（V1 下面没有画面）。
          const maskInput = maskInputs.get(c.id);
          if (maskInput !== undefined)
            filters.push(
              `[${maskInput}:v]format=gray,scale=${width}:${height}[mk${i}]`,
              `[vm${i}][mk${i}]alphamerge[va${i}]`,
              `color=c=0x${maskBackground(c.mask!).slice(1)}:s=${width}x${height}:r=${fps}:d=${length},setsar=1[vb${i}]`,
              `[vb${i}][va${i}]overlay=shortest=1,format=yuv420p,setsar=1[v${i}]`,
            );
        }
        filters.push(
          media[i].source.hasAudio
            ? `[${i}:a]asetpts=PTS-${(media[i].info?.startSeconds ?? 0) + start}/TB,${audioRange},aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo${tempoFilters(speed)},apad,atrim=duration=${length},asetpts=PTS-STARTPTS,volume=${c.volume}${transition.audio}[a${i}]`
            : `anullsrc=r=48000:cl=stereo,atrim=duration=${length},asetpts=PTS-STARTPTS[a${i}]`,
        );
      });
      const videoLengths = videos.map((c) => Math.round((clipLengthUs(c) / 1e6) * fps) / fps);
      const hasBlendTransition = videos.some((c, i) => {
        if (i >= videos.length - 1) return false;
        const win = windows.find((window) => window.clipId === c.id);
        return Boolean(win && isBlendTransition(win.type) && win.beforeUs > 0 && win.afterUs > 0);
      });
      const mainVideoOut = overlays.length ? 'base' : 'video';
      if (padLength > 0) {
        filters.push(
          `color=c=black:s=${width}x${height}:r=${fps}:d=${padLength},setsar=1,format=yuv420p[vpad]`,
          `anullsrc=r=48000:cl=stereo,atrim=duration=${padLength},aformat=sample_fmts=fltp:channel_layouts=stereo[apad]`,
        );
      }
      if (!hasBlendTransition) {
        const segments = videos.map((_, i) => `[v${i}][a${i}]`);
        if (padLength > 0) segments.push('[vpad][apad]');
        filters.push(
          segments.join('') + `concat=n=${segments.length}:v=1:a=1[${mainVideoOut}][original]`,
        );
      } else {
        // 音频按原段拼接，保持总时长与字幕/配乐完全对齐。
        const audioSegments = videos.map((_, i) => `[a${i}]`);
        if (padLength > 0) audioSegments.push('[apad]');
        filters.push(audioSegments.join('') + `concat=n=${audioSegments.length}:v=0:a=1[original]`);
        // 视频段遇到叠化/滑动/擦除时，两端各克隆补齐半程再做 xfade，总时长精确不变。
        const xfadeMap = { dissolve: 'fade', slide: 'slideleft', wipe: 'wipeleft' } as const;
        let currentLabel = 'v0';
        let cumulativeSeconds = videoLengths[0] ?? 0;
        for (let i = 1; i < videos.length; i++) {
          const nextLabel = i === videos.length - 1 && padLength <= 0 ? mainVideoOut : `vc${i}`;
          const seam = windows.find((window) => window.clipId === videos[i - 1].id);
          if (seam && isBlendTransition(seam.type) && seam.beforeUs > 0 && seam.afterUs > 0) {
            const beforeSec = Number((seam.beforeUs / 1e6).toFixed(3));
            const afterSec = Number((seam.afterUs / 1e6).toFixed(3));
            const totalTransitionSec = Number((beforeSec + afterSec).toFixed(3));
            const offsetSec = Number(Math.max(0, cumulativeSeconds - beforeSec).toFixed(3));
            const leftPad = `xfl${i}`;
            const rightPad = `xfr${i}`;
            filters.push(
              `[${currentLabel}]tpad=stop_mode=clone:stop_duration=${afterSec},format=yuv420p[${leftPad}]`,
              `[v${i}]tpad=start_mode=clone:start_duration=${beforeSec},format=yuv420p[${rightPad}]`,
              `[${leftPad}][${rightPad}]xfade=transition=${xfadeMap[seam.type]}:duration=${totalTransitionSec}:offset=${offsetSec},format=yuv420p[${nextLabel}]`,
            );
          } else {
            filters.push(`[${currentLabel}][v${i}]concat=n=2:v=1:a=0,format=yuv420p[${nextLabel}]`);
          }
          currentLabel = nextLabel;
          cumulativeSeconds += videoLengths[i];
        }
        if (padLength > 0) {
          filters.push(`[${currentLabel}][vpad]concat=n=2:v=1:a=0,format=yuv420p[${mainVideoOut}]`);
        } else if (videos.length === 1) {
          filters.push(`[${currentLabel}]copy[${mainVideoOut}]`);
        }
      }
      // 上层画面只在自己的时段内盖住下层；超出成片结尾的部分由 -t 截掉。
      // 上层原声只在音量大于 0 且素材有音轨时参与混音，写法与音轨片段一致。
      const mixInputs: string[] = [];
      // 上层片段带遮罩：在平移到自己的开始时间之前合进透明度，形状外露出下层画面。
      const overlayMask = (k: number, clipId: string) => {
        const maskInput = maskInputs.get(clipId);
        if (maskInput === undefined) return '';
        filters.push(`[${maskInput}:v]format=gray,scale=${width}:${height}[okm${k}]`);
        return `[op${k}];[op${k}][okm${k}]alphamerge`;
      };
      overlays.forEach((c, k) => {
        const i = videos.length + k;
        const start = c.startUs / 1e6;
        const end = start + clipLengthUs(c) / 1e6;
        const speed = clipSpeed(c);
        const below = k === 0 ? 'base' : `ov${k - 1}`;
        const output = k === overlays.length - 1 ? 'video' : `ov${k}`;
        filters.push(
          `[${i}:v]setpts=PTS-STARTPTS,trim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},${speedPts(speed)},${fitFilter(i)},setsar=1,fps=${fps}${overlayMask(k, c.id)},setpts=PTS+${start}/TB[o${k}]`,
        );
        filters.push(
          `[${below}][o${k}]overlay=enable='between(t,${start},${end})':eof_action=pass[${output}]`,
        );
        if (c.volume > 0 && media[i].source.hasAudio) {
          filters.push(
            `[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${tempoFilters(speed)},volume=${c.volume},adelay=${c.startUs / 1000}:all=1[ova${k}]`,
          );
          mixInputs.push(`[ova${k}]`);
        }
      });
      audio.forEach((c, j) => {
        const i = videos.length + overlays.length + j;
        filters.push(
          `[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${tempoFilters(clipSpeed(c))},volume=${c.volume},adelay=${c.startUs / 1000}:all=1[m${j}]`,
        );
      });
      // 转场音效：从接缝前一点开始，让声音的高潮落在切换的瞬间。
      soundWindows.forEach((window, n) => {
        const delayMs = Math.max(0, Math.round((window.atUs - SOUND_LEAD_US) / 1000));
        filters.push(
          `[${media.length + n}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${window.soundVolume},adelay=${delayMs}:all=1[ts${n}]`,
        );
        mixInputs.push(`[ts${n}]`);
      });
      filters.push(
        '[original]' +
          mixInputs.join('') +
          audio.map((_, i) => `[m${i}]`).join('') +
          `amix=inputs=${mixInputs.length + audio.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=true[audio]`,
      );
      await mkdir(this.media.root, { recursive: true });
      // 图片图文按轨从下往上叠加。动画和淡入淡出均从片段起点计时，再对齐到成片时间轴。
      let videoLabel = '[video]';
      const frame = outputFrame(doc);
      const canvasFilter = outputCanvasFilter(doc);
      if (canvasFilter) {
        filters.push(`${videoLabel}${canvasFilter}[canvas]`);
        videoLabel = '[canvas]';
      }
      const images = (doc.graphics ?? [])
        .filter((graphic) => graphic.template === 'image' && graphic.image)
        .filter((graphic) => graphic.startUs / 1e6 < duration)
        .sort(
          (left, right) => (left.track ?? 1) - (right.track ?? 1) || left.startUs - right.startUs,
        );
      for (const [index, graphic] of images.entries()) {
        const input = media.length + soundWindows.length + maskedClips.length + index;
        const layout = imageLayout(graphic, frame);
        const start = graphic.startUs / 1e6;
        const end = Math.min(graphic.endUs / 1e6, duration);
        const clipDuration = end - start;
        const image = graphic.image!;
        const motionVideoId = graphic.motion?.videoFileId;
        if (motionVideoId) {
          // 动态图文以带 Alpha 通道的 VP9 WebM 保存，需显式指定 libvpx-vp9 解码器保留透明通道。
          const motionVideoPath = this.media.resolve(motionVideoId);
          args.push('-c:v', 'libvpx-vp9', '-t', String(clipDuration), '-i', motionVideoPath);
        } else {
          const format =
            image.format ?? (await this.graphicImagePlayback(image.fileId))?.format ?? 'still';
          let imagePath = this.media.resolve(image.fileId);
          if (format === 'gif') args.push('-stream_loop', '-1', '-ignore_loop', '1');
          else if (format === 'apng') {
            if (!apngInputs.has(image.fileId)) {
              const temporary = join(this.media.root, randomUUID() + '.apng');
              temporaryImages.push(temporary);
              apngInputs.set(image.fileId, await loopingApngInput(imagePath, temporary));
            }
            imagePath = apngInputs.get(image.fileId)!;
            args.push('-ignore_loop', '0');
          } else args.push('-loop', '1', '-framerate', String(fps));
          args.push('-t', String(clipDuration), '-i', imagePath);
        }
        const output = `[img${index}]`;
        // 图片与自定义子画布图文按时间线直接显示和隐藏，不默认加淡入淡出过渡。
        filters.push(
          `[${input}:v]settb=AVTB,setpts=PTS-STARTPTS+${start}/TB,fps=${fps}:round=up,format=rgba,scale=${layout.width}:${layout.height},` +
            `colorchannelmixer=aa=${layout.opacity}[image${index}]`,
          `${videoLabel}[image${index}]overlay=${layout.left}:${layout.top}:` +
            `enable='between(t,${start},${end})':eof_action=pass${output}`,
        );
        videoLabel = output;
      }
      // 片段接缝上的动态过场（type=motion）：按接缝窗口全屏叠加透明 VP9 WebM，不改变成片总时长。
      const motionTransitions = windows.filter(
        (window) =>
          window.type === 'motion' &&
          window.motion?.videoFileId &&
          window.beforeUs + window.afterUs > 0 &&
          (window.atUs - window.beforeUs) / 1e6 < duration,
      );
      for (const [index, window] of motionTransitions.entries()) {
        const input =
          media.length + soundWindows.length + maskedClips.length + images.length + index;
        const start = Math.max(0, (window.atUs - window.beforeUs) / 1e6);
        const end = Math.min((window.atUs + window.afterUs) / 1e6, duration);
        const clipDuration = end - start;
        const motionVideoPath = this.media.resolve(window.motion!.videoFileId!);
        args.push('-c:v', 'libvpx-vp9', '-t', String(clipDuration), '-i', motionVideoPath);
        const output = `[mtr${index}]`;
        filters.push(
          `[${input}:v]settb=AVTB,setpts=PTS-STARTPTS+${start}/TB,fps=${fps}:round=up,format=rgba,scale=${frame.width}:${frame.height}[mtrans${index}]`,
          `${videoLabel}[mtrans${index}]overlay=0:0:enable='between(t,${start},${end})':eof_action=pass${output}`,
        );
        videoLabel = output;
      }
      // 字幕和文字图文最后烧进合成好的画面，盖在所有视频轨和图片之上。
      if (doc.subtitles?.length || doc.graphics?.some((graphic) => graphic.template !== 'image')) {
        subtitleFile = join(this.media.root, randomUUID() + '.ass');
        await writeFile(
          subtitleFile,
          buildAss(
            doc.subtitles ?? [],
            frame,
            doc.graphics ?? [],
            doc.subtitleStyle,
            subtitleLayouts,
            doc.translationTrack,
          ),
          'utf8',
        );
        filters.push(
          `${videoLabel}subtitles=filename=${ffmpegFilterPath(subtitleFile)}[subtitled]`,
        );
        videoLabel = '[subtitled]';
      }
      path = join(this.media.root, randomUUID() + '.mp4');
      args.push(
        '-filter_complex',
        filters.join(';'),
        '-map',
        videoLabel,
        '-map',
        '[audio]',
        '-t',
        String(duration),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        path,
      );
      // 合成前的准备（遮罩图、转场音效等）期间也可能已被取消。
      if (signal.aborted) throw new StudioError('RENDER_CANCELLED');
      // 进度按 ffmpeg 日志里已写出的时间（time=时:分:秒）占成片时长的比例算，约每 1% 通知一次界面。
      let reported = 0;
      await runMediaTool(resolveToolPath('ffmpeg'), args, {
        signal,
        onProgress: (chunk) => {
          const matches = [...chunk.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
          const last = matches.at(-1);
          if (!last || duration <= 0) return;
          const seconds = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
          render.progress = Math.min(0.99, seconds / duration);
          if (render.progress - reported < 0.01) return;
          reported = render.progress;
          this.notify({
            type: 'editing.renderProgress',
            payload: { videoId: doc.videoId, outputId: output.id, progress: render.progress },
          });
        },
      });
      const info = await probeMedia(path);
      const file = await this.media.register(path, undefined, {
        ...this.media.owner({ videoId: doc.videoId }),
        category: '成片',
      });
      path = '';
      update({
        status: 'succeeded',
        fileId: file.id,
        durationUs: Math.round(info.durationSeconds * 1e6),
      });
    } catch (error) {
      // 用户取消：ffmpeg 被中止，记为已取消，不当作失败。
      if (signal.aborted) {
        update({ status: 'cancelled', error: '已取消。' });
        return;
      }
      update({ status: 'failed', error: error instanceof Error ? error.message : '成片处理失败' });
      throw error;
    } finally {
      this.renders.delete(output.id);
      if (path) await unlink(path).catch(() => {});
      if (subtitleFile) await unlink(subtitleFile).catch(() => {});
      for (const temporary of temporaryImages) await unlink(temporary).catch(() => {});
    }
  }
}

/** 收集片段转场上引用的动态过场媒体文件（透明 WebM、代表帧与脚本引用图片）。 */
function transitionMediaIds(clips: readonly EditClip[]): string[] {
  const ids = new Set<string>();
  for (const clip of clips) {
    const transition = clip.transitionOut;
    if (!transition) continue;
    if (transition.posterFileId) ids.add(transition.posterFileId);
    if (transition.motion?.videoFileId) ids.add(transition.motion.videoFileId);
    for (const fileId of Object.values(transition.motion?.assets ?? {})) {
      ids.add(fileId);
    }
  }
  return [...ids];
}
