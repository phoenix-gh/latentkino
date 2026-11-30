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
import type { EditingService, SubtitleProgress } from '../editing/service';
import { isNoteClip } from '../editing/note-clips';
import { mergeTranscribedSubtitles, type TranscribedSubtitles } from '../editing/subtitle-merge';
import { measureSubtitleLayouts } from '../editing/subtitle-measure';
import { measureArialBoldWidth } from '../editing/subtitle-text-metrics';
import { outputFrame } from '../editing/output-canvas';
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
  renderVideoInput,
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

  /** 导入素材；音频可选择直接铺到配乐轨（替换原有配乐）并保存。 */
  async importMedia(raw: unknown) {
    const input = importEditMediaInput.parse(raw);
    assert(
      !input.placeAsMusic || input.kind === 'audio',
      'INVALID_MEDIA',
      '只有音频可以铺为配乐。',
    );
    // 铺配乐需要剪辑工程，先确认可以剪辑，避免导入后才发现无法放置。
    if (input.placeAsMusic) this.requireTimeline(input.videoId);
    const source = await this.editing.import({
      videoId: input.videoId,
      path: input.path,
      kind: input.kind,
    });
    const imported = {
      sourceId: source.id,
      title: source.title,
      kind: source.kind,
      durationSeconds: seconds(source.durationUs),
    };
    if (!input.placeAsMusic) return { source: imported };
    const document = this.requireTimeline(input.videoId).document;
    const programUs = programDuration(document.clips);
    assert(programUs > 0, 'EMPTY_EDIT', '时间轴上还没有视频片段，无法铺配乐。');
    const musicClip: EditClip = {
      id: randomUUID(),
      sourceId: source.id,
      track: 'music',
      inUs: 0,
      outUs: Math.min(source.durationUs, programUs),
      startUs: 0,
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
    const hasSubtitles = (state.document.subtitles ?? []).some((subtitle) => subtitle.text.trim());
    const includeSubtitles = input.includeSubtitles ?? hasSubtitles;
    // 外部 agent 没有浏览器画布，由后台按 Arial 粗体字宽表量出字幕排版，
    // 导出的折行和圆角背景与界面一致，不退回直角框。
    const subtitleLayouts = includeSubtitles
      ? measureSubtitleLayouts(
          state.document.subtitles ?? [],
          state.document.subtitleStyle,
          outputFrame(state.document),
          state.document.translationTrack,
          measureArialBoldWidth,
        )
      : undefined;
    const output = this.editing.render({
      videoId: input.videoId,
      expectedRevision: state.document.revision,
      purpose: input.purpose,
      includeSubtitles,
      subtitleLayouts,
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
      durationSeconds: seconds(programDuration(document.clips)),
      tracks,
      subtitles: {
        count: subtitles.length - translationCount,
        translationCount,
        translationLanguage: document.translationTrack?.language,
        job: job ? this.subtitleJobSummary(job) : null,
      },
      graphicCount: document.graphics?.length ?? 0,
      outputs,
    };
  }

  private clipSummary(clip: EditClip, source: EditSource | undefined) {
    return {
      id: clip.id,
      ...(clip.note
        ? { note: clip.note.title || clip.note.kind }
        : { source: source?.title, segmentId: source?.segmentId, sourceKind: source?.kind }),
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
    return {
      id: output.id,
      purpose: output.purpose,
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
              output.signature === state.signature && output.editId === state.document.id,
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
