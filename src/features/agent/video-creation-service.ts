/** 项目内的「视频创作」供外部 agent 使用的入口。编辑分镜、保存提示词和提交任务分别执行。 */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  assert,
  type GenerationResult,
  type Job,
  type Segment,
  type Video,
} from '../../shared/domain';
import { usesBoardShots } from '../../shared/production-flows';
import { resolveSelectableVideoGenerationTarget } from '../../shared/video-settings';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { SettingsService } from '../settings/service';
import type { AuthoringService } from '../authoring/service';
import type { GenerationService } from '../jobs/service';
import type { HistoryService } from '../history/service';
import type { StoryboardContinuation } from '../storyboard/continuation';
import type { StoryboardService } from '../storyboard/service';
import type { BoardShot } from '../storyboard/types';
import { boardSegments, segmentJobs } from '../storyboard/board-production';
import { shotWithReferences } from '../storyboard/board-view';
import { beatsIssue } from '../storyboard/shot-beats';
import { newBoardShot } from '../storyboard/shot-drafts';
import { shotModesFor } from '../storyboard/shot-mode';
import {
  adoptSegmentVideoInput,
  boardInput,
  segmentInput,
  segmentPromptInput,
  shotInput,
  videoJobInput,
} from './video-creation-inputs';

/** 未传的字段沿用已保存的值，只有明确传入镜头列表时才替换时间线。 */
function editTimeline(shot: BoardShot, beats: NonNullable<z.infer<typeof shotInput>['beats']>) {
  const seconds = beats[beats.length - 1].end;
  const shots = beats.map((beat) => {
    const previous = shot.shots.find((item) => item.id === beat.id);
    assert(!beat.id || previous, 'INVALID_SHOTS', '镜头 ID 不属于当前分镜段。');
    return { ...previous, ...beat, id: beat.id ?? randomUUID() };
  });
  const issue = beatsIssue(shots, seconds);
  assert(!issue, 'INVALID_SHOTS', issue);
  return { shots, seconds };
}

export class AgentVideoCreationService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private storyboard: StoryboardService,
    private settings: SettingsService,
    private authoring: AuthoringService,
    private continuation: StoryboardContinuation,
    private jobs: GenerationService,
    private notify: (event: unknown) => void,
    private history?: HistoryService,
  ) {}

  getBoard(raw: unknown) {
    const { videoId } = boardInput.parse(raw);
    const board = this.storyboard.get({ videoId });
    const workspace = this.projects.workspace(videoId);
    const settings = this.settings.list();
    const targets = shotModesFor(workspace.video.productionMode).map((mode) => {
      const target = resolveSelectableVideoGenerationTarget(
        workspace.video,
        workspace.project,
        settings,
        undefined,
        mode,
      );
      return {
        mode,
        name: target?.name,
        available: !!target,
        minSeconds: target?.minSeconds,
        maxSeconds: target?.maxSeconds,
        durationOptions: target?.durationOptions,
        maxReferences: target?.maxReferences,
      };
    });
    return {
      videoId,
      videoRevision: workspace.video.revision,
      productionMode: workspace.video.productionMode ?? 'storyboard',
      targets,
      shots: board.shots.map((shot) => ({
        ...shot,
        segments: boardSegments(workspace, shot.id).map((segment) => ({
          id: segment.id,
          revision: segment.revision,
          title: segment.title,
          plannedSeconds: segment.plannedSeconds,
          mode: segment.generationMode ?? 'T2VA',
          prompts: segment.prompts,
          promptsForMode: segment.promptsForMode,
          references: segment.references,
          adoptedResultId: segment.adoptedResultId,
          jobs: segmentJobs(workspace, segment).map(({ id, status, resultIds }) => ({
            jobId: id,
            status,
            resultIds,
          })),
        })),
      })),
    };
  }

  saveShot(raw: unknown) {
    const input = shotInput.parse(raw);
    const {
      videoId,
      shotId,
      expectedRevision,
      position,
      beats,
      generationMode,
      referenceVersionIds,
      ...fields
    } = input;
    const { shots } = this.storyboard.get({ videoId });
    const original = shotId
      ? shots.find((item) => item.id === shotId)
      : newBoardShot(videoId, shots.length, '分镜段 ' + (shots.length + 1));
    assert(original, 'SHOT_NOT_FOUND', '请选择本集有效的分镜段。');
    let shot: BoardShot = { ...original, ...fields };
    if (beats) Object.assign(shot, editTimeline(original, beats));
    if (generationMode !== undefined) shot.generationMode = generationMode ?? undefined;
    if (referenceVersionIds) {
      const workspace = this.projects.workspace(videoId);
      assert(
        new Set(referenceVersionIds).size === referenceVersionIds.length,
        'INVALID_REFERENCE',
        '参考图版本重复。',
      );
      shot = { ...shot, ...shotWithReferences(workspace, shot, referenceVersionIds) };
      this.storyboard.references(shot, workspace.video);
    }
    const ordered = shots.filter((item) => item.id !== shot.id);
    const index = position ?? original.order;
    assert(index <= ordered.length, 'INVALID_POSITION', '分镜段的位置超出列表范围。');
    ordered.splice(index, 0, shot);
    const saved = this.storyboard.save({ videoId, shots: ordered, expectedRevision });
    this.updated(videoId);
    return {
      videoId,
      shotId: shot.id,
      videoRevision: this.db.require<Video>('video', videoId).revision,
      shot: saved.shots.find((item) => item.id === shot.id),
    };
  }

  savePrompt(raw: unknown) {
    const input = segmentPromptInput.parse(raw);
    const segment = this.requireSegment(input);
    const prompts = {
      ...segment.prompts,
      [input.language]: input.prompt,
      submitLanguage: input.language,
    };
    const saved = this.projects.saveSegment({
      ...segment,
      prompts,
      promptsForMode: segment.generationMode ?? 'T2VA',
    });
    this.updated(input.videoId);
    return { segmentId: saved.id, revision: saved.revision, prompts: saved.prompts };
  }

  async submit(raw: unknown) {
    const input = segmentInput.parse(raw);
    this.requireSegment(input);
    const { videoId, segmentId } = input;
    // 旧版拆段可能需要异步提取上一段尾帧。准备后重新校验修订，确认与入队一起提交或回滚。
    const prepared = await this.continuation.ensure({ videoId, segmentId });
    const job = this.db.transaction(() => {
      const segment = this.requireSegment({ ...input, expectedRevision: prepared.revision });
      const mode = segment.generationMode ?? 'T2VA';
      assert(
        !segment.promptsForMode || segment.promptsForMode === mode,
        'MODE_MISMATCH',
        '生成方式已改变，请核对并重新保存当前方式的最终提示词。',
      );
      const workspace = this.projects.workspace(videoId);
      const target = resolveSelectableVideoGenerationTarget(
        workspace.video,
        workspace.project,
        this.settings.list(),
        undefined,
        mode,
      );
      assert(
        target,
        'WORKFLOW_NOT_CONFIGURED',
        '请在视频设置中选择支持当前生成方式的视频模型或工作流。',
      );
      const segmentIds = [segmentId];
      this.authoring.confirm({ videoId, stage: 'plan', segmentIds });
      return this.jobs.enqueue({ videoId, segmentIds, mode, videoGeneration: target.target })[0];
    });
    this.updated(videoId);
    return { jobId: job.id, videoId, segmentId, status: job.status };
  }

  getJob(raw: unknown) {
    const { videoId, jobId } = videoJobInput.parse(raw);
    const job = this.db.require<Job>('job', jobId);
    const video = this.db.require<Video>('video', videoId);
    assert(
      !video.deletedAt &&
        usesBoardShots(video) &&
        job.videoId === videoId &&
        job.segmentId &&
        !job.assetId,
      'VIDEO_MISMATCH',
      '任务不属于本集的视频段落。',
    );
    return {
      jobId,
      videoId,
      segmentId: job.segmentId,
      status: job.status,
      progress: job.progress,
      error: job.error,
      followUpStoppedAt: job.followUpStoppedAt,
      resultRecoveryNeeded: job.resultRecoveryNeeded,
      results: this.db
        .list<GenerationResult>('result', jobId)
        .map(({ id, fileId, info }) => ({ resultId: id, fileId, info })),
    };
  }

  /** 采用段落的一份生成视频结果，复核规则和下游失效逻辑与界面完全一致。 */
  async adoptResult(raw: unknown) {
    const { videoId, segmentId, resultId } = adoptSegmentVideoInput.parse(raw);
    assert(this.history, 'INVALID_WORKFLOW', '当前环境不支持采用视频结果。');
    const segment = await this.history.adopt({ videoId, segmentId, resultId });
    this.updated(videoId);
    return {
      videoId,
      segmentId: segment.id,
      adoptedResultId: segment.adoptedResultId,
      continuityState: segment.continuityState,
      revision: segment.revision,
    };
  }

  private requireSegment(input: z.infer<typeof segmentInput>) {
    const segment = this.db.require<Segment>('segment', input.segmentId);
    assert(
      segment.active && segment.videoId === input.videoId && segment.planSource?.boardShotId,
      'VIDEO_MISMATCH',
      '请选择本集有效的分镜段落。',
    );
    this.storyboard.requireShot(input.videoId, segment.planSource.boardShotId);
    assert(
      segment.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '段落已有修改，请重新读取分镜。',
    );
    return segment;
  }

  private updated(videoId: string) {
    this.notify({ type: 'agent.storyboard.updated', entityId: videoId });
  }
}
