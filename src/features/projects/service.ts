import { invalidateStoryboardDependents } from '../storyboard/continuation';
import { ACTIVE_ASSET_STATUSES, isJobFollowUpActive } from '../../shared/asset-job-state';
import { validateVideoVisualStyle, type VideoVisualStyle } from '../../shared/visual-style';
import { validateGenerationSettings } from '../settings/video-settings';
import { validateImageGenerationTarget } from '../settings/image-generation';
import { videoProgress } from '../../shared/video-progress';
import { videoSpecWithAspectRatio } from '../../shared/video-aspect-ratio';
import { VIDEO_RESOLUTION_VALUES } from '../../shared/video-resolution';
import { editRenderTargets } from '../editing/service';
import type { EditDocument, EditOutput } from '../editing/types';
import { assertMode } from '../../shared/generation-modes';
import {
  getProductionFlow,
  PROJECT_PRODUCTION_MODES,
  type ProductionMode,
  type ProjectProductionMode,
} from '../../shared/production-flows';
import { invalidateDescendants } from '../continuous/dependencies';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DEFAULT_SPEC,
  STAGES,
  assert,
  type Project,
  type Asset,
  type AssetVersion,
  type GenerationResult,
  type Job,
  type Video,
  type Segment,
  type VideoSpec,
  type VideoResolution,
  type Workspace,
  type Shot,
} from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { assertScheme } from '../prompts/scheme-templates';
import { removeProject, removeVideoTree } from './project-removal';
const specSchema = z.object({
  aspectRatio: z.string().regex(/^\d+:\d+$/),
  width: z.number().int().min(64).max(8192),
  height: z.number().int().min(64).max(8192),
  fps: z.number().min(1).max(120),
  targetSeconds: z.union([z.number().min(1).max(3600), z.literal('auto')]),
  resolution: z.enum(VIDEO_RESOLUTION_VALUES).optional(),
});
export class ProjectService {
  constructor(private db: StudioDb) {}
  create(input: {
    name: string;
    style?: string;
    defaultSpec?: VideoSpec;
    productionMode?: ProjectProductionMode;
  }): Project {
    assert(input.name.trim(), 'INVALID_NAME', '请输入项目名称。');
    assert(
      input.productionMode === undefined || PROJECT_PRODUCTION_MODES.includes(input.productionMode),
      'INVALID_MODE',
      '项目制作方式只能是自由创作或故事创作。',
    );
    const p = {
      name: input.name.trim(),
      description: '',
      style: input.style ?? '',
      defaultSpec: input.defaultSpec ?? DEFAULT_SPEC,
      ratioLocked: false,
      ...(input.productionMode ? { productionMode: input.productionMode } : {}),
    };
    return this.db.put('project', randomUUID(), p).data as Project;
  }
  list() {
    return this.db.list<Project>('project');
  }
  /** 彻底删除项目及其下全部内容，规则见 project-removal.ts。 */
  removeProject(input: { projectId: string; expectedRevision: number }) {
    return removeProject(this.db, input);
  }
  lastOpened() {
    const id = this.db.get<{ projectId: string }>('preference', 'last-opened-project')?.data
      .projectId;
    return { projectId: id && this.db.get<Project>('project', id) ? id : undefined };
  }
  rememberOpened(projectId: string) {
    this.db.require<Project>('project', projectId);
    this.db.put('preference', 'last-opened-project', { projectId });
    return { projectId };
  }
  save(input: Project): Project {
    assert(input.name.trim(), 'INVALID_NAME', '请输入项目名称。');
    specSchema.parse(input.defaultSpec);
    if (input.imageGeneration !== undefined)
      validateImageGenerationTarget(this.db, input.imageGeneration);
    // 新目标在项目入口校验；旧工作流已失效时，仍允许用户修改项目名称等无关内容。
    if (input.videoGeneration !== undefined || input.videoGenerationByMode !== undefined) {
      validateGenerationSettings(this.db, {
        videoGeneration: input.videoGeneration,
        videoGenerationByMode: input.videoGenerationByMode,
      });
    }
    return this.db.transaction(() => {
      const old = this.db.require<Project>('project', input.id);
      if (input.creativeSchemeId && input.creativeSchemeId !== old.creativeSchemeId)
        assertScheme(input.creativeSchemeId, this.db);
      // 制作方式决定视频的步骤和数据结构，已有视频不能跟着切换；项目里没有视频时才允许修改。
      const { mode: _legacyMode, productionMode: requestedMode, ...rest } = input;
      const modeChanged =
        requestedMode !== undefined && requestedMode !== (old.productionMode ?? 'storyboard');
      if (modeChanged) {
        assert(
          PROJECT_PRODUCTION_MODES.includes(requestedMode),
          'INVALID_PRODUCTION_MODE',
          '制作方式只能是自由创作或故事创作。',
        );
        assert(
          this.listVideos(old.id).length === 0,
          'PRODUCTION_MODE_LOCKED',
          '项目里已有视频，不能修改制作方式。',
        );
      }
      const productionMode = modeChanged ? requestedMode : old.productionMode;
      const value = productionMode ? { ...rest, productionMode } : rest;
      const saved = this.db.put('project', input.id, value, input.revision).data;
      if (
        input.ratioLocked &&
        (!old.ratioLocked || old.defaultSpec.aspectRatio !== input.defaultSpec.aspectRatio)
      ) {
        for (const v of this.listVideos(input.id))
          this.db.put(
            'video',
            v.id,
            {
              ...v,
              spec: {
                ...v.spec,
                aspectRatio: input.defaultSpec.aspectRatio,
                width: input.defaultSpec.width,
                height: input.defaultSpec.height,
              },
              stageStates: this.invalidate(v.stageStates, 'brief'),
            },
            v.revision,
          );
      }
      return saved;
    });
  }
  createVideo(input: {
    projectId: string;
    title: string;
    brief?: string;
    spec?: VideoSpec;
    productionMode?: ProductionMode;
    /** 创作方案；未指定时按项目默认（见 scheme-templates 的 videoSchemeId）。 */
    creativeSchemeId?: string;
  }): Video {
    const p = this.db.require<Project>('project', input.projectId);
    assert(input.title.trim(), 'INVALID_NAME', '请输入视频名称。');
    if (input.creativeSchemeId) assertScheme(input.creativeSchemeId, this.db);
    // 未显式指定时用项目的制作方式；显式指定只给脚本和旧流程测试使用，界面不再传。
    const productionMode = input.productionMode ?? p.productionMode ?? 'storyboard';
    return this.db.transaction(() => {
      getProductionFlow({ productionMode });
      const v = this.db.put(
        'video',
        randomUUID(),
        {
          projectId: p.id,
          title: input.title.trim(),
          brief: input.brief ?? '',
          spec: p.ratioLocked ? p.defaultSpec : (input.spec ?? p.defaultSpec),
          stageStates: { brief: 'editing' },
          productionMode,
          ...(input.creativeSchemeId ? { creativeSchemeId: input.creativeSchemeId } : {}),
          ...(productionMode === 'continuous'
            ? { continuous: { firstMode: 'T2VA', motionIntent: '' } }
            : {}),
        },
        0,
        p.id,
      ).data as Video;
      const shot = this.newShot(v.id, 0, input.brief ?? '');
      this.newSegment(
        v.id,
        0,
        '镜头 01',
        // 初始占位段：持续镜头和自动时长没有固定总长，先给 5 秒，分镜生成后会替换。
        input.productionMode === 'continuous' || v.spec.targetSeconds === 'auto'
          ? 5
          : v.spec.targetSeconds,
        '',
        shot.id,
      );
      return v;
    });
  }
  saveGenerationSettings(
    input: {
      videoId: string;
      expectedRevision: number;
      aspectRatio?: string;
      resolution?: VideoResolution;
      visualStyle?: VideoVisualStyle;
    } & import('../../shared/domain').VideoGenerationSettings,
  ): Video {
    const old = this.db.require<Video>('video', input.videoId);
    assert(
      old.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '视频设置已更新，请重新打开。',
    );
    const hasGenerationInput = [
      'videoWorkflowId',
      'videoWorkflowIdsByMode',
      'videoGeneration',
      'videoGenerationByMode',
    ].some((field) => Object.hasOwn(input, field));
    const appearanceOnly =
      !hasGenerationInput &&
      (input.aspectRatio !== undefined ||
        input.resolution !== undefined ||
        input.visualStyle !== undefined);
    if (input.resolution !== undefined) specSchema.shape.resolution.parse(input.resolution);
    const value = {
      // 画幅与风格独立保存，不能清空或重新校验已隐藏的旧生成绑定。
      ...(appearanceOnly ? {} : validateGenerationSettings(this.db, input)),
      visualStyle:
        input.visualStyle === undefined
          ? old.visualStyle
          : validateVideoVisualStyle(input.visualStyle),
    };
    if (input.aspectRatio && input.aspectRatio !== old.spec.aspectRatio) {
      assert(['16:9', '9:16', '1:1', '4:3', '3:4'].includes(input.aspectRatio), 'INVALID_RATIO');
      return this.saveVideo({
        ...old,
        ...value,
        spec: {
          ...videoSpecWithAspectRatio(old.spec, input.aspectRatio),
          ...(input.resolution !== undefined ? { resolution: input.resolution } : {}),
        },
      });
    }
    assert(!old.deletedAt, 'NOT_FOUND', '视频已删除。');
    return this.db.put(
      'video',
      old.id,
      {
        ...old,
        ...value,
        spec:
          input.resolution === undefined ? old.spec : { ...old.spec, resolution: input.resolution },
      },
      old.revision,
    ).data;
  }
  listVideos(projectId: string) {
    return this.db.list<Video>('video', projectId).filter((v) => !v.deletedAt);
  }
  /** 直接删除视频及其下全部内容，只属于它的文件一起删；项目素材保留。规则见 project-removal.ts。 */
  removeVideo(input: { videoId: string; expectedRevision: number }) {
    return removeVideoTree(this.db, input.videoId, () => {
      const video = this.db.require<Video>('video', input.videoId);
      assert(!video.deletedAt, 'NOT_FOUND', '视频已删除。');
      assert(
        video.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '视频已更新，请刷新后再删除。',
      );
      assert(
        !this.db
          .list<import('../../shared/domain').Job>('job')
          .some((job) => job.videoId === video.id && isJobFollowUpActive(job)) &&
          !this.db
            .list<any>('composition', video.id)
            .some((output) => ACTIVE_ASSET_STATUSES.includes(output.status)) &&
          !this.db.list<EditOutput>('edit_output', video.id).some((o) => o.status === 'running'),
        'VIDEO_BUSY',
        '视频仍有生成或导出任务，请等待任务结束后再删除。',
      );
    });
  }
  videoSummaries(projectId: string) {
    const results = this.db
      .list<import('../../shared/domain').GenerationResult>('result')
      .filter((r) => r.projectId === projectId);
    const versions = this.db
      .list<import('../../shared/domain').AssetVersion>('asset_version')
      .filter((v) => v.projectId === projectId);
    return this.listVideos(projectId).map((video) => {
      const segments = this.db
        .list<Segment>('segment', video.id)
        .filter((s) => s.active)
        .sort((a, b) => a.order - b.order);
      const first = segments[0],
        result =
          results.find((r) => r.id === first?.adoptedResultId) ??
          results
            .filter((r) => r.videoId === video.id && r.segmentId === first?.id)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const reference = versions.find(
        (v) =>
          v.id === (video.continuous?.firstFrameVersionId ?? first?.references[0]?.assetVersionId),
      );
      const compositions = this.db.list<Workspace['compositions'][number]>('composition', video.id);
      const progress = this.progress(video, segments, compositions);
      const exportFileId = this.latestExportFileId(video.id, compositions);
      return {
        videoId: video.id,
        progress,
        exportFileId,
        // 采用过的封面优先；没有时取第一段的结果或参考图。
        coverFileId:
          video.cover?.adoptedFileId ?? result?.thumbnailId ?? result?.fileId ?? reference?.fileId,
        coverIsVideo: !video.cover?.adoptedFileId && !!result && !result.thumbnailId,
        segmentCount: segments.filter(
          (s) => video.productionMode !== 'continuous' || s.continuousPlanned || s.adoptedResultId,
        ).length,
        adoptedCount: segments.filter((s) => s.adoptedResultId).length,
      };
    });
  }
  saveVideo(input: Video): Video {
    const old = this.db.require<Video>('video', input.id),
      p = this.db.require<Project>('project', old.projectId);
    assert(!old.deletedAt, 'NOT_FOUND', '视频已删除。');
    assert(input.projectId === old.projectId, 'PROJECT_MISMATCH');
    assert(
      (input.productionMode ?? 'storyboard') === (old.productionMode ?? 'storyboard'),
      'MODE_IMMUTABLE',
      '已有视频不能直接切换制作方式。',
    );
    if (old.productionMode === 'continuous')
      assert(
        input.brief === old.brief &&
          JSON.stringify(input.continuous) === JSON.stringify(old.continuous),
        'CONTINUOUS_OPERATION_REQUIRED',
        '请通过持续镜头的创意开发步骤保存创意和起始图。',
      );
    specSchema.parse(input.spec);
    assert(input.title.trim(), 'INVALID_NAME');
    if (p.ratioLocked)
      assert(
        input.spec.aspectRatio === p.defaultSpec.aspectRatio,
        'RATIO_LOCKED',
        '项目已锁定画幅比例，请到项目设置调整。',
      );
    const changed =
      old.brief !== input.brief || JSON.stringify(old.spec) !== JSON.stringify(input.spec);
    return this.db.put(
      'video',
      input.id,
      {
        ...input,
        visualStyle:
          input.visualStyle === undefined
            ? old.visualStyle
            : validateVideoVisualStyle(input.visualStyle),
        stageStates: changed ? this.invalidate(old.stageStates, 'brief') : old.stageStates,
      },
      input.revision,
    ).data;
  }
  invalidate(states: Video['stageStates'], stage: (typeof STAGES)[number]) {
    const result = { ...states };
    const index = STAGES.indexOf(stage);
    for (let i = index; i < STAGES.length; i++)
      if (result[STAGES[i]]) result[STAGES[i]] = 'needs_update';
    return result;
  }
  newShot(videoId: string, order: number, description = ''): Shot {
    this.db.require('video', videoId);
    return this.db.put(
      'shot',
      randomUUID(),
      { videoId, order, description, motionIntent: '' },
      0,
      videoId,
    ).data;
  }
  newSegment(
    videoId: string,
    order: number,
    title: string,
    seconds: number,
    description = '',
    shotId?: string,
  ): Segment {
    if (shotId) assert(this.db.require<Shot>('shot', shotId).videoId === videoId, 'VIDEO_MISMATCH');
    return this.db.put(
      'segment',
      randomUUID(),
      {
        videoId,
        shotId: shotId ?? randomUUID(),
        order,
        title,
        description,
        plannedSeconds: seconds,
        active: true,
        prompts: { zh: '', en: '', submitLanguage: 'en', syncState: 'synced' },
        references: [],
      },
      0,
      videoId,
    ).data as Segment;
  }
  saveSegment(input: Segment): Segment {
    const old = this.db.require<Segment>('segment', input.id);
    assert(old.videoId === input.videoId, 'VIDEO_MISMATCH');
    const video = this.db.require<Video>('video', input.videoId);
    for (const ref of input.references) {
      const version = this.db.require<import('../../shared/domain').AssetVersion>(
          'asset_version',
          ref.assetVersionId,
        ),
        asset = this.db.require<import('../../shared/domain').Asset>('asset', version.assetId);
      assert(
        version.projectId === video.projectId && (!asset.videoId || asset.videoId === video.id),
        'PROJECT_MISMATCH',
        '只能引用共享素材或当前视频的素材。',
      );
    }
    if (input.generationMode !== undefined) assertMode(input.generationMode);
    assert(
      Number.isFinite(input.plannedSeconds) && input.plannedSeconds > 0,
      'INVALID_DURATION',
      '段落时长必须是大于 0 的秒数。',
    );
    const modeChanged =
      (old.generationMode ?? 'T2VA') !== (input.generationMode ?? old.generationMode ?? 'T2VA');
    const changed =
      old.plannedSeconds !== input.plannedSeconds ||
      modeChanged ||
      old.description !== input.description ||
      JSON.stringify(old.prompts) !== JSON.stringify(input.prompts) ||
      JSON.stringify(old.references) !== JSON.stringify(input.references);
    const prompts = { ...input.prompts };
    if (modeChanged) prompts.syncState = 'outdated';
    if (old.prompts.zh !== prompts.zh || old.prompts.en !== prompts.en)
      prompts.syncState = 'outdated';
    const saved = {
      ...old,
      plannedSeconds: input.plannedSeconds,
      generationMode: input.generationMode ?? old.generationMode,
      promptsForMode:
        input.promptsForMode ??
        old.promptsForMode ??
        (old.prompts.zh || old.prompts.en ? (old.generationMode ?? 'T2VA') : undefined),
      title: input.title,
      description: input.description,
      prompts,
      references: input.references,
      // 音色覆盖只影响下次提交带入的参考音频，不使已生成结果失效；提示词另有重新适配提醒。
      voiceOverrides: input.voiceOverrides,
      promptsVoiceSignature: input.promptsVoiceSignature,
      confirmedRevision: changed
        ? undefined
        : old.confirmedRevision === old.revision
          ? old.revision + 1
          : old.confirmedRevision,
    };
    return this.db.transaction(() => {
      if (changed && old.adoptedResultId) saved.continuityState = 'needs_review';
      const segment = this.db.put('segment', input.id, saved, input.revision).data;
      if (changed) {
        if (video.productionMode === 'continuous')
          invalidateDescendants(this.db, video.id, input.id);
        else {
          invalidateStoryboardDependents(this.db, segment);
          this.db.put(
            'video',
            video.id,
            { ...video, stageStates: this.invalidate(video.stageStates, 'plan') },
            video.revision,
          );
        }
      }
      return segment;
    });
  }
  private progress(video: Video, segments: Segment[], compositions: Workspace['compositions']) {
    let progress = videoProgress(video, segments, compositions);
    const edit = this.db.list<EditDocument>('edit', video.id)[0];
    if (edit) {
      // 导出记录写入的是剥离 variants/activeVariantId 后的版式渲染签名，
      // 需与 editRenderTargets 对齐，否则创建多版式或切换当前版式后会被误判为未导出。
      const targetSignatures = new Set(editRenderTargets(edit).map((target) => target.signature));
      const done = this.db
        .list<EditOutput>('edit_output', video.id)
        .some(
          (o) =>
            o.editId === edit.id &&
            targetSignatures.has(o.signature) &&
            o.purpose === 'export' &&
            o.status === 'succeeded' &&
            o.fileId,
        );
      if (edit.revision > 1 || done)
        progress = {
          complete: !!done,
          stage: 'export',
          completedStages: done
            ? [...getProductionFlow(video).stages]
            : progress.completedStages.filter((s) => s !== 'export'),
        };
    }
    return progress;
  }
  /** 返回当前视频最新可播放的成片文件：优先匹配当前剪辑版本的导出结果，其次最近一次成功导出或旧版合成成片。 */
  private latestExportFileId(
    videoId: string,
    compositions: Workspace['compositions'],
  ): string | undefined {
    const edit = this.db.list<EditDocument>('edit', videoId)[0];
    const editExports = this.db
      .list<EditOutput>('edit_output', videoId)
      .filter(
        (output) => output.purpose === 'export' && output.status === 'succeeded' && output.fileId,
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    if (edit && editExports.length) {
      const targets = editRenderTargets(edit);
      const activeSignature = targets.find((target) => target.isActive)?.signature;
      const targetSignatures = new Set(targets.map((target) => target.signature));
      const activeExports = activeSignature
        ? editExports.filter(
            (output) => output.editId === edit.id && output.signature === activeSignature,
          )
        : [];
      const currentExports = activeExports.length
        ? activeExports
        : editExports.filter(
            (output) => output.editId === edit.id && targetSignatures.has(output.signature),
          );
      const pool = currentExports.length ? currentExports : editExports;
      const chosen =
        pool.filter((output) => output.includeSubtitles !== false).at(-1) ?? pool.at(-1);
      if (chosen?.fileId) return chosen.fileId;
    } else if (editExports.length) {
      const chosen =
        editExports.filter((output) => output.includeSubtitles !== false).at(-1) ??
        editExports.at(-1);
      if (chosen?.fileId) return chosen.fileId;
    }
    const exportedCompositions = compositions
      .filter(
        (composition) =>
          composition.status === 'succeeded' &&
          !!composition.fileId &&
          (composition.purpose === 'export' || (!composition.purpose && composition.confirmed)),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    return exportedCompositions.at(-1)?.fileId;
  }
  /** 剪辑轮询只读取时间轴的来源，避免每次扫描共享素材版本和生成任务。 */
  editingSources(videoId: string) {
    const video = this.db.require<Video>('video', videoId);
    assert(!video.deletedAt, 'NOT_FOUND', '视频已删除。');
    const project = this.db.require<Project>('project', video.projectId);
    const activeSegments = this.db
      .list<Segment>('segment', videoId)
      .filter((s) => s.active)
      .sort((a, b) => a.order - b.order);
    const results = this.db
      .list<GenerationResult>('result')
      .filter((result) => result.videoId === videoId);
    return { project, video, segments: activeSegments, results };
  }

  workspace(videoId: string): Workspace {
    const { project, video, segments: activeSegments, results } = this.editingSources(videoId);
    const currentRanges = activeSegments
      .filter((s) => s.adoptedSelection)
      .map((s) => ({ segmentId: s.id, ...s.adoptedSelection! }));
    const compositions = this.db
      .list<import('../../shared/domain').Composition>('composition', videoId)
      .map((c) =>
        video.productionMode === 'continuous' && c.items
          ? {
              ...c,
              outdated:
                activeSegments.some(
                  (s) => s.adoptedResultId && s.continuityState !== 'confirmed',
                ) ||
                JSON.stringify(
                  c.items.map((i) => ({
                    segmentId: i.segmentId,
                    resultId: i.resultId,
                    inUs: i.inUs,
                    outUs: i.outUs,
                  })),
                ) !== JSON.stringify(currentRanges) ||
                (!!c.specSnapshot && JSON.stringify(c.specSnapshot) !== JSON.stringify(video.spec)),
            }
          : c,
      );
    const assets = this.db
      .list<Asset>('asset', project.id)
      .filter((asset) => !asset.videoId || asset.videoId === videoId);
    const assetIds = new Set(assets.map((asset) => asset.id));
    const inheritedVersions = new Set(assets.map((asset) => asset.sourceAssetVersionId));
    const assetVersions = this.db
      .list<AssetVersion>('asset_version')
      .filter(
        (version) =>
          version.projectId === project.id &&
          (assetIds.has(version.assetId) || inheritedVersions.has(version.id)),
      );
    const sourceJobs = new Set(assetVersions.map((version) => version.sourceJobId));
    return {
      project,
      video,
      progress: this.progress(video, activeSegments, compositions),
      seams: this.db.list('seam', videoId),
      shots: this.db.list<Shot>('shot', videoId),
      segments: activeSegments,
      assets,
      assetVersions,
      results,
      stages: this.db.list('stage', videoId),
      jobs: this.db
        .list<Job>('job')
        .filter(
          (job) =>
            job.videoId === videoId ||
            (job.projectId === project.id && (job.assetId || sourceJobs.has(job.id))),
        ),
      compositions,
    };
  }
}
