/**
 * 项目内「剪辑」供外部 agent 使用的入口：检查能否进入剪辑、读取时间轴摘要、导入素材铺配乐、
 * 后台生成字幕并写回剪辑工程、生成预览或成片、导出字幕文件。
 * 剪辑规则（校验、合成、字幕识别）全部复用 EditingService，这里只负责就绪判断、
 * 读取最新修订号和把结果整理成 agent 易读的摘要。
 */
import { randomUUID } from 'node:crypto';
import { assert, StudioError, type Segment } from '../../shared/domain';
import { getProductionFlow } from '../../shared/production-flows';
import { segmentEditIssue, type SegmentEditIssue } from '../../shared/video-progress';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import { editSignature, type EditingService, type SubtitleProgress } from '../editing/service';
import {
  addVariant,
  applyVariant,
  removeVariant,
  variantDocumentForRender,
  variantRatioLabel,
  type VariantRatio,
} from '../editing/variants';
import { isNoteClip } from '../editing/note-clips';
import { mergeTranscribedSubtitles, type TranscribedSubtitles } from '../editing/subtitle-merge';
import { measureSubtitleLayouts } from '../editing/subtitle-measure';
import { measureArialBoldWidth } from '../editing/subtitle-text-metrics';
import {
  DEFAULT_CANVAS,
  outputFrame,
  storedCanvas,
  type OutputCanvas,
} from '../editing/output-canvas';
import {
  normalizeSubtitleStyle,
  resolveSubtitleStyle,
  type SubtitleStyle,
} from '../editing/subtitle-style';
import {
  graphicCanvasSchema,
  type CanvasLayer,
  type GraphicCanvas,
} from '../editing/graphic-canvas';
import type { EditGraphic, SharedGraphicAsset } from '../editing/graphics';
import {
  AUDIO_TRACKS,
  VIDEO_TRACKS,
  clipLengthUs,
  positionedClips,
  programDuration,
  type EditClip,
  type EditDocument,
  type EditOutput,
  type EditSource,
} from '../editing/types';
import {
  cancelRenderInput,
  editVideoInput,
  generateSubtitlesInput,
  importEditMediaInput,
  manageEditAudioInput,
  manageEditVariantsInput,
  removeEditGraphicInput,
  renderVideoInput,
  saveEditGraphicInput,
  updateEditSettingsInput,
} from './editing-inputs';

/** 一次后台字幕生成的状态，只保存在内存里；应用重启后需要重新生成。 */
interface SubtitleJob {
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  finishedAt?: string;
  secondLanguage?: string;
  progress?: SubtitleProgress;
  subtitleCount?: number;
  // 识别结果为空或与现有字幕相同时不写入剪辑工程。
  saved?: boolean;
  failures: { title: string; message: string }[];
  error?: string;
  // 只用于把识别开始前的错误按原错误码返回，不出现在摘要里。
  errorCode?: string;
}

type EditingState = ReturnType<EditingService['get']>;

const ISSUE_LABELS: Record<SegmentEditIssue, string> = {
  not_adopted: '还没有采用生成结果',
  needs_review: '衔接待检查',
  not_confirmed: '持续镜头尚未确认衔接或采用区间',
};
// 时间轴摘要里只列最近的几份输出，避免回复过长。
const MAX_LISTED_OUTPUTS = 6;

/** 微秒换成秒，保留两位小数。 */
function seconds(micros: number) {
  return Math.round(micros / 1e4) / 100;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class AgentEditingService {
  private subtitleJobs = new Map<string, SubtitleJob>();

  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private editing: EditingService,
  ) {}

  /**
   * 读取剪辑时间轴。还不能剪辑且没有剪辑工程时只返回就绪情况，不创建工程；
   * 否则打开剪辑工程（首次打开会按已采用的 A-roll 铺好 V1），返回轨道、字幕和输出的摘要。
   */
  getTimeline(raw: unknown) {
    const { videoId } = editVideoInput.parse(raw);
    const readiness = this.readiness(videoId);
    if (!readiness.ready && !this.savedDocument(videoId))
      return {
        videoId,
        readiness,
        timeline: null,
        hint: '全部段落采用结果并通过检查后才能进入剪辑；剪辑工程会在下次读取时创建。',
      };
    const state = this.editing.get(videoId);
    return { videoId, readiness, ...this.timelineSummary(state) };
  }

  /** 导入本机素材或引用项目共享 BGM/音效；音频可选择铺到配乐轨（替换原有配乐）或音效轨（追加）。 */
  async importMedia(raw: unknown) {
    const input = importEditMediaInput.parse(raw);
    const hasPath = Boolean(input.path);
    const hasSharedAsset = Boolean(input.sharedAssetId);
    assert(
      hasPath !== hasSharedAsset,
      'INVALID_INPUT',
      '请提供本机路径 path 或项目共享音频素材 sharedAssetId 之一（不能同时传入）。',
    );
    assert(
      !input.versionId || hasSharedAsset,
      'INVALID_INPUT',
      'versionId 只能配合 sharedAssetId 使用。',
    );
    const effectiveKind = hasSharedAsset ? (input.kind ?? 'audio') : input.kind;
    assert(
      effectiveKind === 'video' || effectiveKind === 'audio',
      'INVALID_INPUT',
      '导入本机文件时请指定 kind（video 或 audio）。',
    );
    assert(
      !hasSharedAsset || effectiveKind === 'audio',
      'INVALID_MEDIA',
      '项目共享 BGM / 音效素材只能以 audio 类型引用。',
    );
    assert(
      !(input.placeAsMusic && input.placeAsSfx),
      'INVALID_INPUT',
      'placeAsMusic 与 placeAsSfx 不能同时为 true。',
    );
    const placingAudio = Boolean(input.placeAsMusic || input.placeAsSfx);
    assert(
      !placingAudio || effectiveKind === 'audio',
      'INVALID_MEDIA',
      input.placeAsMusic ? '只有音频可以铺为配乐。' : '只有音频可以铺为音效。',
    );
    // 铺音轨需要剪辑工程，先确认可以剪辑，避免导入后才发现无法放置。
    if (placingAudio) this.requireTimeline(input.videoId);
    const source = hasSharedAsset
      ? await this.editing.useSharedAudio({
          videoId: input.videoId,
          assetId: input.sharedAssetId!,
          versionId: input.versionId,
        })
      : await this.editing.import({
          videoId: input.videoId,
          path: input.path,
          kind: effectiveKind,
          title: input.title,
        });
    const imported = {
      sourceId: source.id,
      title: source.title,
      kind: source.kind,
      durationSeconds: seconds(source.durationUs),
      ...(source.sharedAssetId ? { sharedAssetId: source.sharedAssetId } : {}),
      ...(source.audioCategory ? { audioCategory: source.audioCategory } : {}),
    };
    if (!placingAudio) return { source: imported };
    const document = this.requireTimeline(input.videoId).document;
    const programUs = programDuration(document.clips);
    assert(programUs > 0, 'EMPTY_EDIT', '时间轴上还没有视频片段，无法铺入音轨。');
    const startUs = Math.round((input.startSeconds ?? 0) * 1_000_000);
    assert(startUs < programUs, 'INVALID_RANGE', '音轨放置起点超出成片时长。');
    const outUs = Math.min(source.durationUs, programUs - startUs);
    if (input.placeAsMusic) {
      const musicClip: EditClip = {
        id: randomUUID(),
        sourceId: source.id,
        track: 'music',
        inUs: 0,
        outUs,
        startUs,
        volume: input.volume ?? 1,
      };
      const replacedClipCount = document.clips.filter((clip) => clip.track === 'music').length;
      const saved = this.editing.save({
        ...document,
        clips: [...document.clips.filter((clip) => clip.track !== 'music'), musicClip],
      });
      const placedClip = saved.clips.find((clip) => clip.id === musicClip.id) ?? musicClip;
      return {
        source: imported,
        music: {
          clipId: placedClip.id,
          start: seconds(placedClip.startUs),
          end: seconds(placedClip.startUs + clipLengthUs(placedClip)),
          volume: placedClip.volume,
          replacedClipCount,
        },
        revision: saved.revision,
      };
    }
    const sfxClip: EditClip = {
      id: randomUUID(),
      sourceId: source.id,
      track: 'sfx',
      inUs: 0,
      outUs,
      startUs,
      volume: input.volume ?? 1,
    };
    const saved = this.editing.save({
      ...document,
      clips: [...document.clips, sfxClip],
    });
    const placedClip = saved.clips.find((clip) => clip.id === sfxClip.id) ?? sfxClip;
    return {
      source: imported,
      sfx: {
        clipId: placedClip.id,
        start: seconds(placedClip.startUs),
        end: seconds(placedClip.startUs + clipLengthUs(placedClip)),
        volume: placedClip.volume,
      },
      revision: saved.revision,
    };
  }

  /** 重命名或删除本集剪辑音频素材，以及修改或移除配乐/音效轨片段。 */
  async manageAudio(raw: unknown) {
    const input = manageEditAudioInput.parse(raw);
    if (input.action === 'rename_source') {
      assert(input.sourceId, 'MISSING_SOURCE_ID', '重命名音频素材时请传入 sourceId。');
      assert(
        input.title !== undefined,
        'MISSING_TITLE',
        '重命名音频素材时请传入 title（空字符串可恢复文件名）。',
      );
      const updated = this.editing.renameSource({
        videoId: input.videoId,
        sourceId: input.sourceId,
        title: input.title,
      });
      return {
        videoId: input.videoId,
        action: input.action,
        source: {
          sourceId: updated.id,
          title: updated.title,
          ...(updated.fileName ? { fileName: updated.fileName } : {}),
          ...(updated.customTitle ? { customTitle: updated.customTitle } : {}),
          durationSeconds: seconds(updated.durationUs),
        },
      };
    }
    if (input.action === 'remove_source') {
      assert(input.sourceId, 'MISSING_SOURCE_ID', '删除音频素材时请传入 sourceId。');
      const removed = await this.editing.removeSource({
        videoId: input.videoId,
        sourceId: input.sourceId,
      });
      return {
        videoId: input.videoId,
        action: input.action,
        removedSourceId: removed.sourceId,
        removedFiles: removed.removedFiles,
      };
    }
    assert(input.clipId, 'MISSING_CLIP_ID', '操作音频片段时请传入 clipId。');
    const state = this.requireTimeline(input.videoId);
    const document = state.document;
    const targetClip = document.clips.find((clip) => clip.id === input.clipId);
    assert(targetClip, 'NOT_FOUND', '时间轴上找不到指定音频片段。');
    assert(
      targetClip.track === 'music' || targetClip.track === 'sfx',
      'INVALID_TRACK',
      '只能对配乐（music）或音效（sfx）轨上的片段执行该操作。',
    );
    if (input.action === 'rename_clip') {
      assert(
        input.name !== undefined,
        'MISSING_NAME',
        '修改片段名称时请传入 name（空字符串可恢复素材名）。',
      );
      const nextName = input.name.trim() || undefined;
      const nextClips = document.clips.map((clip) => {
        if (clip.id !== targetClip.id) return clip;
        const { name: _previousName, ...rest } = clip;
        return nextName ? { ...rest, name: nextName } : rest;
      });
      const saved = this.editing.save({ ...document, clips: nextClips });
      const savedClip = saved.clips.find((clip) => clip.id === targetClip.id) ?? targetClip;
      const source = state.sources.find((item) => item.id === savedClip.sourceId);
      return {
        videoId: input.videoId,
        action: input.action,
        revision: saved.revision,
        clip: this.clipSummary(savedClip, source),
      };
    }
    const nextClips = document.clips.filter((clip) => clip.id !== targetClip.id);
    const saved = this.editing.save({ ...document, clips: nextClips });
    return {
      videoId: input.videoId,
      action: input.action,
      revision: saved.revision,
      removedClipId: targetClip.id,
      track: targetClip.track,
    };
  }

  /**
   * 在后台识别 V1 片段的原声生成字幕，立即返回状态；完成后按界面相同的规则整体替换字幕轨并保存。
   * 进度和结果通过 getTimeline 的 subtitles.job 查看。
   */
  async generateSubtitles(raw: unknown) {
    const input = generateSubtitlesInput.parse(raw);
    const running = this.subtitleJobs.get(input.videoId);
    assert(
      running?.status !== 'running',
      'JOB_ACTIVE',
      '字幕正在生成，请用 get_edit_timeline 查看进度。',
    );
    const document = this.requireTimeline(input.videoId).document;
    assert(
      document.clips.some((clip) => clip.track === 'video' && !isNoteClip(clip)),
      'EMPTY_EDIT',
      '视频轨上还没有片段，无法生成字幕。',
    );
    const job: SubtitleJob = {
      status: 'running',
      startedAt: new Date().toISOString(),
      secondLanguage: input.secondLanguage,
      failures: [],
    };
    this.subtitleJobs.set(input.videoId, job);
    const task = this.runSubtitleJob(input.videoId, job, document.clips, input.secondLanguage);
    // 模型未配置、语言无效等检查在识别开始前就会失败；等一轮事件循环，把这类错误直接返回给调用方。
    await new Promise((resolve) => setImmediate(resolve));
    if (job.status === 'failed' && !job.progress) {
      this.subtitleJobs.delete(input.videoId);
      await task;
      throw new StudioError(job.errorCode ?? 'SUBTITLE_FAILED', job.error);
    }
    return { videoId: input.videoId, job: this.subtitleJobSummary(job) };
  }

  /** 用最新修订生成预览或成片；字幕排版由后台量好，和界面导出一致。立即返回，进度看 getTimeline。 */
  renderVideo(raw: unknown) {
    const input = renderVideoInput.parse(raw);
    const state = this.requireTimeline(input.videoId);
    assert(
      !input.variantId ||
        state.document.variants?.some((variant) => variant.id === input.variantId),
      'INVALID_VARIANT',
      '指定的成片版式不存在，请先用 get_edit_timeline 查看 variants。',
    );
    const targetDoc = variantDocumentForRender(state.document, input.variantId);
    const hasSubtitles = (targetDoc.subtitles ?? []).some((subtitle) => subtitle.text.trim());
    const includeSubtitles = input.includeSubtitles ?? hasSubtitles;
    // 外部 agent 没有浏览器画布，由后台按 Arial 粗体字宽表量出字幕排版，
    // 导出的折行和圆角背景与界面一致，不退回直角框。
    const subtitleLayouts = includeSubtitles
      ? measureSubtitleLayouts(
          targetDoc.subtitles ?? [],
          targetDoc.subtitleStyle,
          outputFrame(targetDoc),
          targetDoc.translationTrack,
          measureArialBoldWidth,
        )
      : undefined;
    const output = this.editing.render({
      videoId: input.videoId,
      expectedRevision: state.document.revision,
      purpose: input.purpose,
      includeSubtitles,
      subtitleLayouts,
      ...(input.variantId ? { variantId: input.variantId } : {}),
    });
    // 占位块在成片里会被跳过，提醒 agent 时间轴上还有没放素材的地方。
    const skippedNoteClips = state.document.clips.filter(isNoteClip).length;
    return {
      output: this.outputSummary(output, state),
      ...(skippedNoteClips ? { skippedNoteClips } : {}),
    };
  }

  cancelRender(raw: unknown) {
    const input = cancelRenderInput.parse(raw);
    const output = this.editing.cancelRender(input);
    return { output: this.outputSummary(output) };
  }

  /** 按成片时间导出 SRT 字幕文件，不修改剪辑工程。 */
  exportSubtitles(raw: unknown) {
    const { videoId } = editVideoInput.parse(raw);
    const state = this.requireTimeline(videoId);
    return this.editing.exportSubtitles({ videoId, expectedRevision: state.document.revision });
  }

  /** 修改剪辑输出画布规格（画幅、缩放、位置）、原声/译文字幕默认样式以及当前版式的隐藏轨道。 */
  updateSettings(raw: unknown) {
    const input = updateEditSettingsInput.parse(raw);
    assert(
      input.canvas !== undefined ||
        input.subtitleStyle !== undefined ||
        input.translationSubtitleStyle !== undefined ||
        input.hiddenTracks !== undefined,
      'MISSING_INPUT',
      '请至少传入 canvas、subtitleStyle、translationSubtitleStyle 或 hiddenTracks 之一。',
    );
    const state = this.requireTimeline(input.videoId);
    let nextDocument: EditDocument = state.document;
    if (input.canvas !== undefined) {
      const nextCanvas: OutputCanvas | undefined =
        input.canvas === null
          ? undefined
          : storedCanvas({ ...(nextDocument.canvas ?? DEFAULT_CANVAS), ...input.canvas });
      const variants = nextDocument.variants?.map((variant) =>
        variant.id === nextDocument.activeVariantId
          ? { ...variant, name: variantRatioLabel(nextDocument.spec.aspectRatio, nextCanvas) }
          : variant,
      );
      nextDocument = {
        ...nextDocument,
        canvas: nextCanvas,
        ...(variants ? { variants } : {}),
      };
    }
    if (input.subtitleStyle !== undefined) {
      const nextStyle = applySubtitleStylePatch(nextDocument.subtitleStyle, input.subtitleStyle);
      nextDocument = { ...nextDocument, subtitleStyle: nextStyle };
    }
    if (input.translationSubtitleStyle !== undefined) {
      assert(
        nextDocument.translationTrack,
        'NO_TRANSLATION_TRACK',
        '当前剪辑没有双语译文轨，请先生成双语字幕。',
      );
      const nextTranslationStyle = applySubtitleStylePatch(
        nextDocument.translationTrack.style,
        input.translationSubtitleStyle,
      );
      nextDocument = {
        ...nextDocument,
        translationTrack: {
          ...nextDocument.translationTrack,
          style: nextTranslationStyle,
        },
      };
    }
    if (input.hiddenTracks !== undefined) {
      const nextHidden = input.hiddenTracks?.length ? [...new Set(input.hiddenTracks)] : undefined;
      nextDocument = { ...nextDocument, hiddenTracks: nextHidden };
    }
    const saved = this.editing.save(nextDocument);
    return {
      videoId: input.videoId,
      revision: saved.revision,
      activeVariantId: saved.activeVariantId ?? null,
      variants: variantSummaries(saved),
      spec: specSummary(saved),
      canvas: canvasSummary(saved),
      hiddenTracks: saved.hiddenTracks ?? [],
      subtitleStyle: saved.subtitleStyle ?? null,
      resolvedSubtitleStyle: resolveSubtitleStyle(saved.subtitleStyle, undefined),
      translationStyle: saved.translationTrack?.style ?? null,
      resolvedTranslationStyle: saved.translationTrack
        ? resolveSubtitleStyle(saved.translationTrack.style, undefined)
        : null,
    };
  }

  /** 新增、切换或删除多版式剪辑版式（如 16:9 与 9:16 共享时间轴，各自保存画布、样式与隐藏轨道）。 */
  manageVariants(raw: unknown) {
    const input = manageEditVariantsInput.parse(raw);
    const state = this.requireTimeline(input.videoId);
    let nextDocument: EditDocument;
    if (input.action === 'add') {
      assert(input.ratio, 'MISSING_RATIO', '新增版式时请传入 ratio（如 9:16）。');
      nextDocument = addVariant(state.document, input.ratio as VariantRatio, randomUUID());
    } else {
      assert(input.variantId, 'MISSING_VARIANT_ID', '切换或删除版式时请传入 variantId。');
      assert(
        state.document.variants?.some((variant) => variant.id === input.variantId),
        'INVALID_VARIANT',
        '指定的版式不存在，请先用 get_edit_timeline 查看 variants。',
      );
      if (input.action === 'remove') {
        assert(
          (state.document.variants?.length ?? 0) > 1,
          'CANNOT_REMOVE_LAST_VARIANT',
          '至少保留一个成片版式，无法删除最后一个版式。',
        );
        nextDocument = removeVariant(state.document, input.variantId);
      } else {
        nextDocument = applyVariant(state.document, input.variantId);
      }
    }
    const saved = this.editing.save(nextDocument);
    return {
      videoId: input.videoId,
      revision: saved.revision,
      activeVariantId: saved.activeVariantId ?? null,
      variants: variantSummaries(saved),
      canvas: canvasSummary(saved),
      hiddenTracks: saved.hiddenTracks ?? [],
    };
  }

  /**
   * 预处理图文保存请求：解析来源子画布（当前图文、同项目其他集图文、共享图文库或完整 canvas），
   * 套用 layerUpdates 并校验合法性，返回待主进程渲染成透明 PNG 的 GraphicCanvas。
   */
  prepareGraphic(raw: unknown) {
    const input = saveEditGraphicInput.parse(raw);
    const state = this.requireTimeline(input.videoId);
    const resolved = this.resolveGraphicDraft(state, input);
    return { canvas: resolved.canvas };
  }

  /**
   * 将主进程渲染好的子画布透明 PNG 写入媒体库，并在剪辑时间轴上新增或更新该图文。
   * 新建图文默认从 0 秒铺满整集时长，方便批量为多集添加片头/顶部标题栏。
   */
  async saveGraphic(raw: unknown) {
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const dataUrl = record.dataUrl;
    assert(
      typeof dataUrl === 'string' && dataUrl.length > 0,
      'INVALID_MEDIA',
      '缺少子画布渲染结果。',
    );
    const input = saveEditGraphicInput.parse(raw);
    const state = this.requireTimeline(input.videoId);
    const resolved = this.resolveGraphicDraft(state, input);
    const image = await this.editing.saveGraphicCanvas({
      videoId: input.videoId,
      canvas: resolved.canvas,
      dataUrl,
    });
    const document = state.document;
    const totalUs = programDuration(document.clips);
    const existing = resolved.existing;
    const startUs =
      input.startSeconds !== undefined
        ? Math.round(input.startSeconds * 1_000_000)
        : (existing?.startUs ?? 0);
    const defaultEndUs = existing?.endUs ?? (totalUs > startUs ? totalUs : startUs + 5_000_000);
    const endUs =
      input.endSeconds !== undefined ? Math.round(input.endSeconds * 1_000_000) : defaultEndUs;
    assert(endUs > startUs, 'INVALID_GRAPHIC', '图文结束时间必须大于开始时间。');
    const track = input.track ?? resolved.baseTrack;
    const graphic: EditGraphic = {
      id: existing?.id ?? randomUUID(),
      startUs,
      endUs,
      track,
      template: 'image',
      position: existing?.position ?? resolved.basePosition,
      center: input.center ?? resolved.baseCenter,
      canvasScale: input.canvasScale ?? resolved.baseCanvasScale,
      canvas: resolved.canvas,
      image,
      lines: [],
    };
    const previousGraphics = document.graphics ?? [];
    const nextGraphics = existing
      ? previousGraphics.map((item) => (item.id === existing.id ? graphic : item))
      : [...previousGraphics, graphic];
    const graphicTrackCount = Math.max(document.graphicTrackCount ?? 1, track);
    const saved = this.editing.save({
      ...document,
      graphics: nextGraphics,
      graphicTrackCount,
    });
    const savedGraphic = (saved.graphics ?? []).find((item) => item.id === graphic.id) ?? graphic;
    return {
      videoId: input.videoId,
      revision: saved.revision,
      graphic: graphicSummary(savedGraphic),
    };
  }

  /** 从剪辑时间轴移除指定图文。 */
  removeGraphic(raw: unknown) {
    const input = removeEditGraphicInput.parse(raw);
    const state = this.requireTimeline(input.videoId);
    const document = state.document;
    const previousGraphics = document.graphics ?? [];
    assert(
      previousGraphics.some((item) => item.id === input.graphicId),
      'NOT_FOUND',
      '时间轴上找不到指定图文。',
    );
    const nextGraphics = previousGraphics.filter((item) => item.id !== input.graphicId);
    const saved = this.editing.save({
      ...document,
      graphics: nextGraphics.length ? nextGraphics : undefined,
    });
    return {
      videoId: input.videoId,
      revision: saved.revision,
      removedGraphicId: input.graphicId,
      graphicCount: saved.graphics?.length ?? 0,
    };
  }

  private resolveGraphicDraft(
    state: EditingState,
    input: ReturnType<typeof saveEditGraphicInput.parse>,
  ) {
    const document = state.document;
    const existing = input.graphicId
      ? (document.graphics ?? []).find((item) => item.id === input.graphicId)
      : undefined;
    assert(!input.graphicId || existing, 'NOT_FOUND', '时间轴上找不到要更新的图文。');
    const sourceCount =
      Number(Boolean(input.copyFrom)) +
      Number(Boolean(input.sharedGraphicId)) +
      Number(Boolean(input.canvas));
    assert(sourceCount <= 1, 'INVALID_INPUT', 'copyFrom、sharedGraphicId 与 canvas 不能同时传入。');
    let baseCanvas: GraphicCanvas | undefined;
    let baseTrack = existing?.track ?? 1;
    let basePosition = existing?.position ?? ('top-left' as const);
    let baseCenter = existing?.center ?? { x: 0.5, y: 0.25 };
    let baseCanvasScale = existing?.canvasScale ?? 0.8;
    if (input.canvas) {
      baseCanvas = input.canvas;
    } else if (input.copyFrom) {
      const targetVideo = this.projects.workspace(input.videoId).video;
      const sourceVideo = this.projects.workspace(input.copyFrom.videoId).video;
      assert(
        sourceVideo.projectId === targetVideo.projectId,
        'PROJECT_MISMATCH',
        '只能从同一项目内的其他视频复制图文。',
      );
      const sourceEdit = this.db.list<EditDocument>('edit', input.copyFrom.videoId)[0];
      const sourceGraphic = sourceEdit?.graphics?.find(
        (item) => item.id === input.copyFrom!.graphicId,
      );
      assert(
        sourceGraphic?.canvas,
        'NOT_FOUND',
        '来源视频中找不到指定的子画布图文，请先用 get_edit_timeline 确认图文 ID。',
      );
      baseCanvas = sourceGraphic.canvas;
      baseTrack = sourceGraphic.track ?? 1;
      basePosition = sourceGraphic.position ?? basePosition;
      baseCenter = sourceGraphic.center ?? baseCenter;
      baseCanvasScale = sourceGraphic.canvasScale ?? baseCanvasScale;
    } else if (input.sharedGraphicId) {
      const shared = state.sharedGraphicAssets.find((item) => item.id === input.sharedGraphicId);
      assert(shared?.asset.canvas, 'NOT_FOUND', '项目共享图文库中找不到指定子画布图文。');
      baseCanvas = shared.asset.canvas;
      baseCenter = shared.asset.center ?? baseCenter;
      baseCanvasScale = shared.asset.canvasScale ?? baseCanvasScale;
    } else if (existing?.canvas) {
      baseCanvas = existing.canvas;
    }
    assert(
      baseCanvas,
      'MISSING_INPUT',
      '新建图文请提供 copyFrom、sharedGraphicId 或 canvas；更新已有图文时该图文需包含子画布。',
    );
    const updatedCanvas = applyGraphicLayerUpdates(baseCanvas, input.layerUpdates);
    return {
      existing,
      canvas: graphicCanvasSchema.parse(updatedCanvas),
      baseTrack,
      basePosition,
      baseCenter,
      baseCanvasScale,
    };
  }

  /** 剪辑就绪情况：与进度判断共用 segmentEditIssue，逐段列出还不能剪辑的原因。 */
  private readiness(videoId: string) {
    const { video, segments } = this.projects.editingSources(videoId);
    const continuous = getProductionFlow(video).mode === 'continuous';
    const blockedSegments = segments.flatMap((segment: Segment, index) => {
      const issue = segmentEditIssue(segment, continuous);
      return issue
        ? [
            {
              order: index + 1,
              segmentId: segment.id,
              title: segment.title,
              issue,
              reason: ISSUE_LABELS[issue],
            },
          ]
        : [];
    });
    return {
      ready: segments.length > 0 && blockedSegments.length === 0,
      segmentCount: segments.length,
      blockedSegments,
    };
  }

  private savedDocument(videoId: string) {
    return this.db.list<EditDocument>('edit', videoId)[0];
  }

  /** 需要剪辑工程的操作：已有工程直接打开；没有工程时必须先满足就绪条件。 */
  private requireTimeline(videoId: string): EditingState {
    if (!this.savedDocument(videoId)) {
      const readiness = this.readiness(videoId);
      assert(
        readiness.ready,
        'EDIT_NOT_READY',
        readiness.segmentCount
          ? `还不能进入剪辑：${readiness.blockedSegments
              .map((segment) => `第 ${segment.order} 段「${segment.title}」${segment.reason}`)
              .join('；')}。`
          : '本集还没有生成段落，无法进入剪辑。',
      );
    }
    return this.editing.get(videoId);
  }

  private async runSubtitleJob(
    videoId: string,
    job: SubtitleJob,
    clips: EditClip[],
    secondLanguage: string | undefined,
  ) {
    try {
      const result = await this.editing.transcribe(
        { videoId, clips, secondLanguage },
        (progress) => {
          job.progress = progress;
        },
      );
      job.failures = result.failures;
      job.subtitleCount = result.subtitles.length;
      job.saved = this.saveTranscription(videoId, result);
      job.status = 'succeeded';
    } catch (error) {
      job.status = 'failed';
      job.error = errorMessage(error);
      job.errorCode = error instanceof StudioError ? error.code : undefined;
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  }

  /**
   * 识别期间剪辑工程可能被界面保存过，合并时总是重读最新文档；
   * 保存时遇到修订冲突再重读重试一次。返回是否写入了新字幕。
   */
  private saveTranscription(videoId: string, result: TranscribedSubtitles) {
    for (let attempt = 0; ; attempt++) {
      const document = this.editing.get(videoId).document;
      const nextDocument = mergeTranscribedSubtitles(document, result);
      if (!nextDocument) return false;
      try {
        this.editing.save(nextDocument);
        return true;
      } catch (error) {
        const conflict = error instanceof StudioError && error.code === 'REVISION_CONFLICT';
        if (!conflict || attempt > 0) throw error;
      }
    }
  }

  private timelineSummary(state: EditingState) {
    const document = state.document;
    const sourcesById = new Map(state.sources.map((source) => [source.id, source]));
    const clips = positionedClips(document.clips);
    const tracks = [...VIDEO_TRACKS, ...AUDIO_TRACKS].flatMap((track) => {
      const trackClips = clips.filter((clip) => clip.track === track);
      if (!trackClips.length) return [];
      return [
        {
          track,
          clips: trackClips
            .sort((left, right) => left.startUs - right.startUs)
            .map((clip) => this.clipSummary(clip, sourcesById.get(clip.sourceId))),
        },
      ];
    });
    const subtitles = document.subtitles ?? [];
    const translationCount = subtitles.filter((item) => item.track === 'translation').length;
    const job = this.subtitleJobs.get(document.videoId);
    const outputs = [...state.outputs]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, MAX_LISTED_OUTPUTS)
      .map((output) => this.outputSummary(output, state));
    return {
      revision: document.revision,
      activeVariantId: document.activeVariantId ?? null,
      variants: variantSummaries(document),
      spec: specSummary(document),
      canvas: canvasSummary(document),
      hiddenTracks: document.hiddenTracks ?? [],
      durationSeconds: seconds(programDuration(document.clips)),
      tracks,
      subtitles: {
        count: subtitles.length - translationCount,
        translationCount,
        translationLanguage: document.translationTrack?.language,
        style: document.subtitleStyle ?? null,
        resolvedStyle: resolveSubtitleStyle(document.subtitleStyle, undefined),
        translationStyle: document.translationTrack?.style ?? null,
        resolvedTranslationStyle: document.translationTrack
          ? resolveSubtitleStyle(document.translationTrack.style, undefined)
          : null,
        job: job ? this.subtitleJobSummary(job) : null,
      },
      graphicCount: document.graphics?.length ?? 0,
      graphics: (document.graphics ?? []).map(graphicSummary),
      sharedGraphics: state.sharedGraphicAssets
        .filter((item) => Boolean(item.asset.canvas))
        .map(sharedGraphicSummary),
      sharedAudioAssets: state.sharedAudioAssets.map((item) => ({
        assetId: item.assetId,
        versionId: item.versionId,
        type: item.type,
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        durationSeconds: seconds(item.durationUs),
      })),
      audioSources: state.sources
        .filter((source) => source.kind === 'audio')
        .map((source) => {
          const usedClipCount = document.clips.filter((clip) => clip.sourceId === source.id).length;
          return {
            sourceId: source.id,
            title: source.title,
            ...(source.fileName ? { fileName: source.fileName } : {}),
            ...(source.customTitle ? { customTitle: source.customTitle } : {}),
            durationSeconds: seconds(source.durationUs),
            usedClipCount,
            ...(source.sharedAssetId ? { sharedAssetId: source.sharedAssetId } : {}),
            ...(source.audioCategory ? { audioCategory: source.audioCategory } : {}),
            canRename: !source.segmentId && !source.sharedAssetId,
            canRemove: !source.segmentId && !source.resultId && usedClipCount === 0,
          };
        }),
      outputs,
    };
  }

  private clipSummary(clip: EditClip, source: EditSource | undefined) {
    return {
      id: clip.id,
      ...(clip.note
        ? { note: clip.note.title || clip.note.kind }
        : {
            source: clip.name?.trim() || source?.title,
            segmentId: source?.segmentId,
            sourceKind: source?.kind,
            ...(source?.sharedAssetId ? { sharedAssetId: source.sharedAssetId } : {}),
            ...(source?.audioCategory ? { audioCategory: source.audioCategory } : {}),
          }),
      start: seconds(clip.startUs),
      end: seconds(clip.startUs + clipLengthUs(clip)),
      in: seconds(clip.inUs),
      out: seconds(clip.outUs),
      volume: clip.volume,
      ...(clip.speed && clip.speed !== 1 ? { speed: clip.speed } : {}),
      ...(clip.transitionOut
        ? {
            transition: {
              type: clip.transitionOut.type,
              durationSeconds: seconds(clip.transitionOut.durationUs),
            },
          }
        : {}),
    };
  }

  /** 输出摘要；传入剪辑状态时标出它是否对应当前剪辑（剪辑改动后旧输出不再是最新）。 */
  private outputSummary(output: EditOutput, state?: EditingState) {
    const expectedSignature = state
      ? output.variantId &&
        state.document.variants?.some((variant) => variant.id === output.variantId)
        ? editSignature(variantDocumentForRender(state.document, output.variantId))
        : state.signature
      : undefined;
    return {
      id: output.id,
      purpose: output.purpose,
      ...(output.variantId ? { variantId: output.variantId } : {}),
      status: output.status,
      ...(output.progress !== undefined
        ? { progress: Math.round(output.progress * 100) / 100 }
        : {}),
      includeSubtitles: output.includeSubtitles ?? true,
      fileId: output.fileId,
      ...(output.durationUs ? { durationSeconds: seconds(output.durationUs) } : {}),
      ...(state
        ? {
            matchesCurrentEdit:
              output.signature === expectedSignature && output.editId === state.document.id,
          }
        : {}),
      ...(output.error ? { error: output.error } : {}),
      createdAt: output.createdAt,
    };
  }

  private subtitleJobSummary(job: SubtitleJob) {
    const { errorCode: _errorCode, ...summary } = job;
    return summary;
  }
}

type SubtitleStylePatch = {
  [Key in keyof SubtitleStyle]?: SubtitleStyle[Key] | null;
};

/** 合并局部字幕样式补丁：undefined 保持原值，null 清除覆盖，全部清空返回 undefined。 */
function applySubtitleStylePatch(
  current: SubtitleStyle | undefined,
  patch: SubtitleStylePatch | null,
): SubtitleStyle | undefined {
  if (patch === null) return undefined;
  const merged: SubtitleStyle = { ...current };
  for (const key of Object.keys(patch) as (keyof SubtitleStyle)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete merged[key];
    else (merged as Record<string, unknown>)[key] = value;
  }
  return normalizeSubtitleStyle(merged);
}

function specSummary(document: EditDocument) {
  return {
    aspectRatio: document.spec.aspectRatio,
    width: document.spec.width,
    height: document.spec.height,
    fps: document.spec.fps,
  };
}

function canvasSummary(document: Pick<EditDocument, 'spec' | 'canvas'>) {
  const canvas = document.canvas ?? DEFAULT_CANVAS;
  const frame = outputFrame(document);
  return {
    ratio: canvas.ratio,
    scale: canvas.scale,
    x: canvas.x,
    y: canvas.y,
    outputWidth: frame.width,
    outputHeight: frame.height,
  };
}

function variantSummaries(doc: Pick<EditDocument, 'spec' | 'activeVariantId' | 'variants'>) {
  return (doc.variants ?? []).map((variant) => ({
    id: variant.id,
    name: variant.name,
    active: variant.id === doc.activeVariantId,
    canvas: canvasSummary({ spec: doc.spec, canvas: variant.canvas }),
    hiddenTracks: variant.hiddenTracks ?? [],
  }));
}

function applyGraphicLayerUpdates(
  canvas: GraphicCanvas,
  updates: ReturnType<typeof saveEditGraphicInput.parse>['layerUpdates'],
): GraphicCanvas {
  if (!updates?.length) return canvas;
  const layers: CanvasLayer[] = canvas.layers.map((layer) => ({ ...layer }));
  for (const update of updates) {
    assert(
      update.layerId || update.matchText,
      'INVALID_INPUT',
      '每条 layerUpdates 需要提供 layerId 或 matchText。',
    );
    const index = update.layerId
      ? layers.findIndex((layer) => layer.id === update.layerId)
      : layers.findIndex(
          (layer) => layer.kind === 'text' && layer.text.trim() === update.matchText!.trim(),
        );
    assert(
      index !== -1,
      'NOT_FOUND',
      update.layerId
        ? `子画布中找不到图层 ${update.layerId}。`
        : `子画布中找不到文字为「${update.matchText}」的文字图层。`,
    );
    const target = layers[index];
    const common = {
      ...(update.x !== undefined ? { x: update.x } : {}),
      ...(update.y !== undefined ? { y: update.y } : {}),
      ...(update.width !== undefined ? { width: update.width } : {}),
    };
    if (target.kind === 'text') {
      layers[index] = {
        ...target,
        ...common,
        ...(update.text !== undefined ? { text: update.text } : {}),
        ...(update.fill !== undefined ? { fill: update.fill } : {}),
        ...(update.size !== undefined ? { size: update.size } : {}),
        ...(update.font !== undefined ? { font: update.font } : {}),
        ...(update.bold !== undefined ? { bold: update.bold } : {}),
        ...(update.align !== undefined ? { align: update.align } : {}),
      };
    } else if (target.kind === 'line') {
      layers[index] = {
        ...target,
        ...common,
        ...(update.height !== undefined ? { height: update.height } : {}),
        ...(update.fill !== undefined ? { fill: update.fill } : {}),
      };
    } else {
      layers[index] = { ...target, ...common };
    }
  }
  return { ...canvas, layers };
}

function graphicSummary(graphic: EditGraphic) {
  return {
    id: graphic.id,
    name: graphic.canvas?.name ?? graphic.image?.name ?? graphic.lines?.[0]?.text ?? '图文',
    track: graphic.track ?? 1,
    startSeconds: seconds(graphic.startUs),
    endSeconds: seconds(graphic.endUs),
    template: graphic.template,
    center: graphic.center,
    canvasScale: graphic.canvasScale,
    imageFileId: graphic.image?.fileId,
    ...(graphic.canvas ? { canvas: graphic.canvas } : {}),
  };
}

function sharedGraphicSummary(shared: SharedGraphicAsset) {
  return {
    id: shared.id,
    name: shared.asset.canvas?.name ?? shared.asset.image?.name ?? '共享图文',
    center: shared.asset.center,
    canvasScale: shared.asset.canvasScale,
    canvas: shared.asset.canvas,
  };
}
