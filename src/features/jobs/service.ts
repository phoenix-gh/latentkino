import {
  resolveSegmentVoices,
  workflowAcceptsAudio,
  type SegmentVoice,
} from '../../shared/segment-voices';
import { assetSummary, isDesignAsset, isLibraryImageType } from '../../shared/asset-content';
import { assetEditableContent } from '../../shared/asset-editing';
import { ReferenceImageService } from '../assets/reference-image-service';
import { AssetDraftService } from '../assets/draft-service';
import { AssetTemplateService } from '../prompts/asset-template-service';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { listGenerationTasks } from './task-list';
import type { CloudService } from '../cloud/service';
import type { ColabService } from '../cloud/colab-service';
import { colabPrompt, taskModelDependencies } from '../workflows/model-dependencies';
import type { RunningHubService } from '../cloud/runninghub-service';
import type { LlmLogger } from '../logs/console';
import { assertBoardPlanSource } from '../storyboard/plan-source';
import { assertStoryboardSource } from '../storyboard/continuation';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { assertMode, assertModeInputs, modeReferences } from '../../shared/generation-modes';
import { resolveKeyframes } from './keyframes';
import { assertContinuationSource, firstSourceIdentity } from '../continuous/dependencies';
import { randomUUID, randomInt } from 'node:crypto';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join, extname } from 'node:path';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { AssetService } from '../assets/service';
import type { SettingsService } from '../settings/service';
import {
  assert,
  StudioError,
  type Job,
  type ComfyService,
  type Workflow,
  type Project,
  type Segment,
  type Video,
  type Asset,
  type AssetVersion,
  type MediaFile,
  type GenerationResult,
  type GenerationTaskSummary,
  type Mode,
  type VideoGenerationTarget,
} from '../../shared/domain';
import { compileWorkflow, exposedParamKey } from '../workflows/compiler';
import { acceptsReferenceSlot } from '../workflows/binding-rules';
import { ComfyClient } from './comfy-client';
import { probeMedia, probeAudioSource } from '../media/process';
import {
  imageApiBucketKey,
  imageModelTimeoutMs,
  resolveApiImageSize,
  resolveImageApiConcurrency,
} from '../../shared/image-generation';
import { ImageApiConcurrencyTracker } from './image-api-concurrency';
import { videoResolution } from '../../shared/video-resolution';
import { toolMediaParameters } from '../h3-tool/rules';
import { ImageApiJobRunner } from './image-api-runner';
import { VideoApiJobRunner } from './video-api-runner';
import {
  resolveApiVideoSize,
  resolveVideoTarget,
  videoModelTimeoutMs,
} from '../../shared/video-generation';
/** 平台繁忙时重新提交的间隔；RunningHub 文档建议等待 30–120 秒。 */
const REMOTE_BUSY_RETRY_MS = 30 * 1000;
/** 预传素材的有效期；超过后重新上传，避免平台清理临时文件后提交失败。 */
const PREPARED_MEDIA_TTL_MS = 2 * 60 * 60 * 1000;
/** 尚未提交的任务状态；只有这些任务需要上传素材。 */
const BEFORE_SUBMIT = ['created', 'waiting_instance', 'waiting_service', 'uploading'];
type JobMedia = { names: string[]; audioNames: string[] };
/** 远端已完成任务的下载来源：执行客户端和输出节点给出的文件列表。 */
type DownloadSource = {
  client: ExecutionClient;
  outputs: ReturnType<ExecutionClient['outputs']>;
};
type ExecutionClient = Pick<
  ComfyClient,
  'upload' | 'submit' | 'findAccepted' | 'query' | 'outputs' | 'download' | 'cancelTask'
>;
const ACTIVE = [
  'created',
  'waiting_instance',
  'waiting_service',
  'uploading',
  'submitting',
  'queued',
  'running',
  'downloading',
  'unknown',
];
export class GenerationService {
  private pausedServices = new Set<string>();
  private inFlight = new Map<string, Promise<void>>();
  /** 正在预传素材的任务；轮到该任务时先等预传结束，避免重复上传。 */
  private preUploads = new Map<string, Promise<void>>();
  /** 正在下载结果的任务；下载不占用服务，但关机前需要等待。 */
  private downloads = new Map<string, Promise<void>>();
  private ticking = false;
  private timer?: ReturnType<typeof setInterval>;
  private unsubscribeImageConcurrency?: () => void;
  private imageApi: ImageApiJobRunner;
  private videoApi: VideoApiJobRunner;
  private imageApiConcurrency: ImageApiConcurrencyTracker;
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private assets: AssetService,
    private settings: SettingsService,
    private notify: (event: unknown) => void,
    private cloud?: CloudService,
    logs?: LlmLogger,
    private runningHub?: RunningHubService,
    private colab?: ColabService,
    imageApiConcurrency?: ImageApiConcurrencyTracker,
  ) {
    this.imageApiConcurrency = imageApiConcurrency ?? new ImageApiConcurrencyTracker();
    // 图片 API 任务释放槽位后立即尝试补位，不必等下一次 2 秒轮询。
    this.unsubscribeImageConcurrency = this.imageApiConcurrency.onRelease(() => {
      if (this.timer) void this.tick();
    });
    // API 生图请求与文字请求写同一份控制台日志。
    this.imageApi = new ImageApiJobRunner(
      db,
      assets,
      settings,
      (job, patch) => this.update(job, patch),
      logs,
    );
    this.videoApi = new VideoApiJobRunner(db, assets, settings, (job, patch) =>
      this.update(job, patch),
    );
  }
  start() {
    for (const job of this.db.list<Job>('job')) {
      if (job.followUpStoppedAt) continue;
      if (job.snapshot.videoApi) this.videoApi.recover(job);
      else if (job.snapshot.imageApi) this.imageApi.recover(job);
      else if (job.cancelRequested && ACTIVE.includes(job.status))
        this.update(job, {
          status:
            !job.remotePromptId && ['submitting', 'unknown'].includes(job.status)
              ? 'unknown'
              : 'interrupted',
          error: '取消任务流程已中断，后续提交已停止，请核对实例后重试关机。',
        });
      else if (['uploading', 'submitting'].includes(job.status))
        this.update(job, { status: job.status === 'submitting' ? 'unknown' : 'created' });
    }
    this.timer = setInterval(() => void this.tick(), 2000);
    void this.tick();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribeImageConcurrency?.();
    this.unsubscribeImageConcurrency = undefined;
    this.imageApi.stop();
    this.videoApi.stop();
  }
  retryImageDownload(input: { jobId: string }) {
    const original = this.db.require<Job>('job', input.jobId);
    const job = original.snapshot.videoApi
      ? this.videoApi.retry(original)
      : this.imageApi.retry(original);
    void this.tick();
    return job;
  }
  list(input?: { scope?: 'active' | 'all'; offset?: number; limit?: number }): {
    items: GenerationTaskSummary[];
    total: number;
  } {
    return listGenerationTasks(this.db, input);
  }
  stopFollowUp(input: { jobId: string }): Job {
    const job = this.db.require<Job>('job', input.jobId);
    if (job.followUpStoppedAt) return job;
    assert(
      job.status === 'unknown',
      'JOB_FOLLOW_UP_UNAVAILABLE',
      '只有待核实任务可以停止跟进，请刷新任务状态。',
    );
    // 停止本地核查不代表远端取消；保留 unknown 让云关机继续核实未确认提交。
    return this.update(job, { followUpStoppedAt: new Date().toISOString() });
  }
  async cancel(input: { jobId: string }) {
    let job = this.db.require<Job>('job', input.jobId);
    if (!isJobFollowUpActive(job)) return job;
    const submissionUncertain = ['submitting', 'unknown'].includes(job.status);
    job = this.update(job, {
      cancelRequested: true,
      status: 'interrupted',
      error: '用户取消任务。',
    });
    this.imageApi.cancel(job.id);
    this.videoApi.cancel(job.id);
    const key = job.snapshot.serviceId;
    if (key && !job.snapshot.imageApi && !job.snapshot.videoApi) {
      await this.inFlight.get(key);
      job = this.db.require<Job>('job', job.id);
      const service = this.settings.resolveComfyForManagement(key);
      if (job.remotePromptId) {
        try {
          if (service.colab && !(await this.colab?.reconnectJob(job.colabRuntimeId)))
            throw new StudioError('COLAB_BUSY', '请在 Colab 运行时核对远端队列。');
          const connection = service.colab ? this.settings.resolveComfyForManagement(key) : service;
          await this.executionClient(connection, job.snapshot.workflow!).cancelTask(
            job.remotePromptId,
          );
        } catch (error) {
          // 本地已经停止；远端取消失败必须保留明确提示，不能宣称远端已停止。
          const current = this.db.require<Job>('job', job.id);
          this.db.put(
            'job',
            job.id,
            {
              ...current,
              error: `本地已取消，远端取消未确认：${error instanceof Error ? error.message : String(error)}`,
            },
            current.revision,
          );
        }
      } else if (service.runningHub || submissionUncertain) {
        const current = this.db.require<Job>('job', job.id);
        this.db.put(
          'job',
          job.id,
          { ...current, error: '本地已取消，请在生成服务核对远端任务是否仍在执行。' },
          current.revision,
        );
      }
    } else if (job.snapshot.imageApi || job.snapshot.videoApi) {
      const current = this.db.require<Job>('job', job.id);
      this.db.put(
        'job',
        job.id,
        { ...current, error: '本地请求已取消；提供商可能仍在执行已接收的生成任务。' },
        current.revision,
      );
    }
    this.notify({ type: 'job.updated', entityId: job.id });
    return this.db.require<Job>('job', job.id);
  }
  async cancelAll() {
    const targets = this.db.list<Job>('job').filter(isJobFollowUpActive);
    return Promise.allSettled(targets.map((job) => this.cancel({ jobId: job.id })));
  }
  private update(job: Job, patch: Partial<Job>): Job {
    const current = this.db.require<Job>('job', job.id),
      saved = this.db.put(
        'job',
        job.id,
        {
          ...current,
          ...patch,
          ...(current.cancelRequested && current.status === 'interrupted'
            ? { status: current.status, error: current.error }
            : {}),
        },
        current.revision,
      ).data;
    this.notify({
      type: 'job.updated',
      entityId: saved.id,
      revision: saved.revision,
      payload: { videoId: saved.videoId, status: saved.status },
    });
    return saved;
  }
  enqueue(input: {
    videoId: string;
    segmentIds: string[];
    mode?: Mode;
    workflowId?: string;
    workflowIds?: Partial<Record<Mode, string>>;
    videoGeneration?: VideoGenerationTarget;
    videoGenerations?: Partial<Record<Mode, VideoGenerationTarget>>;
  }): Job[] {
    const workspace = this.projects.workspace(input.videoId);
    const continuous = workspace.video.productionMode === 'continuous';
    if (continuous) assert(workspace.video.brief.trim(), 'PLAN_UNCONFIRMED', '请先填写创意。');
    assert(
      input.segmentIds.length > 0 && new Set(input.segmentIds).size === input.segmentIds.length,
      'INVALID_SEGMENTS',
    );
    if (continuous)
      assert(input.segmentIds.length === 1, 'INVALID_SEGMENTS', '持续镜头每次只生成当前一段。');
    return this.db.transaction(() =>
      input.segmentIds.map((segmentId) => {
        const segment = workspace.segments.find((candidate) => candidate.id === segmentId);
        assert(segment, 'VIDEO_MISMATCH');
        if (!continuous) {
          // 分镜工作台允许逐段确认；其他段还在编辑时，整集方案仍是待确认。
          const stages = workspace.video.stageStates;
          assert(
            stages.plan === 'confirmed' ||
              stages.assets === 'confirmed' ||
              (stages.plan === 'pending_confirmation' && segment.planSource?.boardShotId),
            'PLAN_UNCONFIRMED',
            '请先确认生成方案。',
          );
          assertBoardPlanSource(this.db, segment);
          assert(
            segment.confirmedRevision === segment.revision,
            'PLAN_UNCONFIRMED',
            '当前段落有修改，请重新确认方案。',
          );
          assertStoryboardSource(this.db, segment);
        } else {
          assertContinuationSource(this.db, segment);
          if (segment.continuationSource)
            assert(
              segment.generationMode === 'I2VA' &&
                segment.references.length === 1 &&
                segment.references[0].assetVersionId ===
                  segment.continuationSource.assetVersionId &&
                segment.references[0].role === 'first_frame',
              'SOURCE_RESULT_CHANGED',
              '请重新准备接续帧。',
            );
          else
            assert(
              segment.order === 0,
              'SOURCE_REQUIRED',
              '请先采用上一段结果，再选择接续帧作为本段起始图。',
            );
        }
        const mode =
          segment.generationMode ??
          (input.workflowIds || input.videoGenerations ? 'T2VA' : input.mode);
        assertMode(mode);
        if (segment.generationMode && input.mode && !input.workflowIds && !input.videoGenerations)
          assert(
            input.mode === segment.generationMode,
            'MODE_MISMATCH',
            '本次类型与段落类型不同，请先修改段落生成类型并核对提示词。',
          );
        const resolved = resolveStoredVideoSettings(
          this.db,
          workspace.video,
          workspace.project,
          input.videoGenerations?.[mode] ??
            input.videoGeneration ??
            input.workflowIds?.[mode] ??
            input.workflowId,
          mode,
        );
        const target = resolveVideoTarget(this.settings.list(), resolved.target);
        assert(target, 'WORKFLOW_NOT_CONFIGURED', '请为当前段落类型选择可用的视频模型或工作流。');
        const workflow = target.workflow;
        assert(
          target.modes.includes(mode),
          'MODE_MISMATCH',
          '所选视频模型或工作流不支持当前段落类型，请选择兼容方案。',
        );
        if (target.target.source === 'openai') {
          assert(
            mode === 'T2VA' || mode === 'I2VA',
            'MODE_MISMATCH',
            '此视频接口仅支持文生视频和首帧图生视频。',
          );
        }
        const active = this.db
          .list<Job>('job')
          .find((job) => job.segmentId === segmentId && isJobFollowUpActive(job));
        assert(!active, 'JOB_ACTIVE', '此段落已有任务，请在历史中查看状态。');
        assert(
          segment.plannedSeconds <= target.maxSeconds &&
            segment.plannedSeconds >= target.minSeconds &&
            segment.plannedSeconds > 0,
          'INVALID_DURATION',
          '段落时长超出所选生成方案限制，请重新规划。',
        );
        assert(
          !target.durationOptions.length || target.durationOptions.includes(segment.plannedSeconds),
          'INVALID_DURATION',
          '所选视频模型或工作流不支持此段落时长，请重新规划。',
        );
        assertModeInputs(mode, segment.references);
        const references = modeReferences(mode, segment.references);
        assert(
          references.length <= target.maxReferences,
          'REFERENCE_LIMIT',
          '参考图数量超过所选生成方案限制。',
        );
        for (const ref of references) {
          const version = this.db.get<AssetVersion>('asset_version', ref.assetVersionId)?.data;
          const asset = version ? this.db.get<Asset>('asset', version.assetId)?.data : undefined;
          assert(
            version?.projectId === workspace.project.id &&
              asset &&
              (!asset.videoId || asset.videoId === workspace.video.id),
            'PROJECT_MISMATCH',
            '引用素材不属于当前项目或已不可用。',
          );
          assert(
            this.db.get<MediaFile>('file', version.fileId)?.data.mime.startsWith('image/'),
            'MISSING_INPUT',
            '当前类型需要有效的图片素材。',
          );
        }
        const prompt = segment.prompts[segment.prompts.submitLanguage];
        assert(prompt.trim(), 'EMPTY_PROMPT');
        const voices = this.segmentVoices(workspace, segment, mode, workflow);
        const snapshot: Job['snapshot'] = {
          mode,
          videoSpec: structuredClone(workspace.video.spec),
          prompt,
          prompts: structuredClone(segment.prompts),
          description: segment.description,
          references: structuredClone(references),
          ...(voices.length ? { voices: structuredClone(voices) } : {}),
          plannedSeconds: segment.plannedSeconds,
          seed: randomInt(0, 2147483647),
          ...(segment.continuationSource
            ? { continuationSource: structuredClone(segment.continuationSource) }
            : continuous
              ? { firstSource: structuredClone(firstSourceIdentity(workspace.video, segment)) }
              : {}),
        };
        if (workflow) {
          snapshot.workflow = structuredClone(workflow);
          snapshot.serviceId = this.settings.generationServiceId(workflow.serviceId);
          snapshot.execution = this.settings.generationTarget(workflow.serviceId);
          compileWorkflow(
            workflow,
            this.parameters(
              snapshot,
              references.map((_, index) => `input-${index}.png`),
              voices.map((_, index) => `voice-${index}.wav`),
            ),
          );
        } else {
          const provider = target.provider;
          const model = target.model;
          assert(provider && model, 'VIDEO_MODEL_UNAVAILABLE', '视频模型不可用，请重新选择。');
          snapshot.videoApi = {
            providerId: provider.id,
            providerName: provider.name,
            baseUrl: provider.baseUrl,
            modelId: model.id,
            model: model.model,
            modelName: model.name || model.model,
            size: resolveApiVideoSize(model, workspace.video.spec),
            timeoutMs: videoModelTimeoutMs(model),
            protocol: 'openai-videos',
          };
          snapshot.execution = {
            provider: 'openai',
            serviceName: provider.name,
            baseUrl: provider.baseUrl,
          };
        }
        return this.db.put(
          'job',
          randomUUID(),
          {
            projectId: workspace.project.id,
            videoId: workspace.video.id,
            segmentId,
            status: 'created',
            snapshot,
            correlationId: randomUUID(),
            sourceRevision: segment.revision,
            resultIds: [],
          },
          0,
          segmentId,
        ).data as Job;
      }),
    );
  }
  generateAsset(input: {
    assetId: string;
    draftRevision?: number;
    serviceId?: string;
    videoId?: string;
    references?: import('../../shared/domain').AssetRef[];
    referenceImageIds?: string[];
    parameters?: Record<string, unknown>;
    imageGeneration?: import('../../shared/domain').ImageGenerationTarget;
  }): Job {
    const asset =
      input.draftRevision === undefined
        ? this.db.require<Asset>('asset', input.assetId)
        : new AssetDraftService(this.db).readAsset({
            assetId: input.assetId,
            expectedRevision: input.draftRevision,
          }).asset;
    if (input.draftRevision !== undefined) {
      assert(asset.name.trim(), 'INVALID_NAME', '请输入素材名称。');
    }
    const project = this.db.require<Project>('project', asset.projectId);
    const target = this.settings.resolveImageGeneration(project, input.imageGeneration);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(
      !this.db.list<Job>('job').some((job) => job.assetId === asset.id && isJobFollowUpActive(job)),
      'JOB_ACTIVE',
    );
    const videoId = input.videoId ?? asset.videoId;
    const video = videoId ? this.db.require<Video>('video', videoId) : undefined;
    assert(!video || video.projectId === project.id, 'PROJECT_MISMATCH');
    assert(!asset.videoId || asset.videoId === videoId, 'VIDEO_MISMATCH');
    const references =
      input.references ??
      (asset.sourceAssetVersionId
        ? [{ assetVersionId: asset.sourceAssetVersionId, role: asset.type, slot: 0 }]
        : []);
    const uploadedReferences = new ReferenceImageService(this.db, this.assets.media).resolve(
      project.id,
      input.referenceImageIds ?? [],
    );
    const referenceCount = references.length + uploadedReferences.length;
    if (target.source === 'workflow') {
      assert(
        referenceCount <= target.workflow.maxReferences,
        'REFERENCE_LIMIT',
        '图片工作流支持的参考图数量不足，请调整工作流或引用素材。',
      );
    } else {
      assert(
        !referenceCount || target.model.imageOptions?.supportsReferences,
        'IMAGE_REFERENCES_UNSUPPORTED',
        '此图片模型未启用参考图支持，请选择支持参考图的 API 模型或 ComfyUI 工作流。',
      );
      assert(
        referenceCount <= (target.model.imageOptions?.maxReferences ?? 1),
        'REFERENCE_LIMIT',
        '参考图数量超过所选图片模型的上限。',
      );
    }
    for (const [index, reference] of references.entries()) {
      const version = this.db.require<AssetVersion>('asset_version', reference.assetVersionId);
      const source = this.db.require<Asset>('asset', version.assetId);
      assert(
        version.projectId === project.id && (!source.videoId || source.videoId === videoId),
        'PROJECT_MISMATCH',
      );
      const file = this.db.require<MediaFile>('file', version.fileId);
      assert(file.mime.startsWith('image/'), 'INVALID_MEDIA');
      if (target.source === 'workflow') {
        assert(
          acceptsReferenceSlot(target.workflow, index, referenceCount),
          'REFERENCE_BINDING_REQUIRED',
          `图片工作流未绑定第 ${index + 1} 张参考图，请在工作流设置中配置图片输入。`,
        );
      } else {
        assert(
          ['image/png', 'image/jpeg', 'image/webp'].includes(file.mime),
          'INVALID_MEDIA',
          'API 参考图仅支持 PNG、JPEG 和 WebP。',
        );
      }
    }
    for (const [index] of uploadedReferences.entries()) {
      const slot = references.length + index;
      if (target.source === 'workflow') {
        assert(
          acceptsReferenceSlot(target.workflow, slot, referenceCount),
          'REFERENCE_BINDING_REQUIRED',
          `图片工作流未绑定第 ${slot + 1} 张参考图，请在工作流设置中配置图片输入。`,
        );
      }
    }
    // 提取素材只有画面描述；已编写的完整提示词原样提交，不再次附加风格或构图。
    const prompt = asset.prompt.trim()
      ? asset.prompt
      : isDesignAsset(asset)
        ? new AssetTemplateService(this.db).buildImagePrompt({
            projectId: project.id,
            assetId: asset.id,
            assetType: asset.type,
            assetOverrides: assetEditableContent(asset),
            imageSize: target.source === 'openai' ? target.size : undefined,
          })
        : '';
    assert(prompt.trim(), 'EMPTY_PROMPT', '请先编辑并确认素材提示词。');
    const videoSpec = structuredClone(video?.spec ?? project.defaultSpec);
    const parameters =
      input.parameters && isLibraryImageType(asset.type)
        ? { ...input.parameters, prompt }
        : input.parameters;
    const snapshot: Job['snapshot'] = {
      // 保存提交时的编辑内容；任务完成时继续输入的草稿不能改变图片对应的设定。
      assetContent: structuredClone({ ...assetEditableContent(asset), prompt }),
      videoSpec,
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh', syncState: 'synced' },
      description: assetSummary(asset),
      references: structuredClone(references),
      referenceImageIds: uploadedReferences.map(({ image }) => image.id),
      plannedSeconds: 0,
      seed: randomInt(0, 2147483647),
      parameters,
    };
    if (target.source === 'workflow') {
      snapshot.workflow = structuredClone(target.workflow);
      snapshot.serviceId = this.settings.generationServiceId(
        target.workflow.serviceId,
        input.serviceId,
      );
      snapshot.execution = this.settings.generationTarget(
        target.workflow.serviceId,
        input.serviceId,
      );
      compileWorkflow(
        target.workflow,
        this.parameters(
          snapshot,
          Array.from({ length: referenceCount }, (_, index) => `input-${index}.png`),
        ),
      );
    } else {
      const requestedSpec = {
        width: Number(input.parameters?.width ?? videoSpec.width),
        height: Number(input.parameters?.height ?? videoSpec.height),
      };
      assert(
        Number.isFinite(requestedSpec.width) &&
          requestedSpec.width > 0 &&
          Number.isFinite(requestedSpec.height) &&
          requestedSpec.height > 0,
        'INVALID_IMAGE_SIZE',
      );
      const explicitSize =
        typeof input.parameters?.size === 'string' ? input.parameters.size : target.size;
      snapshot.imageApi = {
        providerId: target.provider.id,
        providerName: target.provider.name,
        baseUrl: target.provider.baseUrl,
        modelId: target.model.id,
        model: target.model.model,
        modelName: target.model.name || target.model.model,
        size: resolveApiImageSize(target.model, requestedSpec, explicitSize),
        timeoutMs: imageModelTimeoutMs(target.model),
        supportsReferences: target.model.imageOptions?.supportsReferences ?? false,
        maxReferences: target.model.imageOptions?.maxReferences ?? 1,
      };
      snapshot.execution = {
        provider: 'openai',
        serviceName: target.provider.name,
        baseUrl: target.provider.baseUrl,
      };
    }
    return this.db.put(
      'job',
      randomUUID(),
      {
        assetId: asset.id,
        videoId,
        projectId: project.id,
        status: 'created',
        snapshot,
        correlationId: randomUUID(),
        sourceRevision: asset.revision,
        resultIds: [],
      },
      0,
      asset.id,
    ).data as Job;
  }

  trial(input: {
    projectId: string;
    workflowId: string;
    serviceId?: string;
    parameters: Record<string, unknown>;
    references?: { assetVersionId: string; role: string; slot: number }[];
    referenceImageIds?: string[];
  }): Job {
    const p = this.db.require<Project>('project', input.projectId),
      workflow = this.db.require<Workflow>('workflow', input.workflowId),
      prompt = String(input.parameters.prompt ?? '');
    assert(workflow.enabled, 'WORKFLOW_DISABLED', '工作流已移除，请重新选择。');
    assert(prompt.trim(), 'EMPTY_PROMPT');
    const uploadedReferences = new ReferenceImageService(this.db, this.assets.media).resolve(
      input.projectId,
      input.referenceImageIds ?? [],
    );
    const existingReferenceCount = input.references?.length ?? 0;
    const referenceCount = existingReferenceCount + uploadedReferences.length;
    assert(
      referenceCount <= workflow.maxReferences,
      'REFERENCE_LIMIT',
      '图片工作流支持的参考图数量不足。',
    );
    for (const [index] of uploadedReferences.entries()) {
      const slot = existingReferenceCount + index;
      assert(
        acceptsReferenceSlot(workflow, slot, referenceCount),
        'REFERENCE_BINDING_REQUIRED',
        `图片工作流未绑定第 ${slot + 1} 张参考图。`,
      );
    }
    const snapshot = {
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId, input.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId, input.serviceId),
      videoSpec: structuredClone(p.defaultSpec),
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh' as const, syncState: 'synced' as const },
      description: '工作流试运行',
      references: input.references ?? [],
      referenceImageIds: uploadedReferences.map(({ image }) => image.id),
      plannedSeconds: Number(input.parameters.durationSeconds ?? Math.min(5, workflow.maxSeconds)),
      seed: randomInt(0, 2147483647),
      parameters: input.parameters,
    };
    compileWorkflow(
      workflow,
      this.parameters(
        snapshot,
        Array.from(
          { length: snapshot.references.length + uploadedReferences.length },
          (_, index) => `input-${index}.png`,
        ),
      ),
    );
    return this.db.put(
      'job',
      randomUUID(),
      {
        projectId: p.id,
        status: 'created',
        snapshot,
        correlationId: randomUUID(),
        sourceRevision: workflow.revision,
        resultIds: [],
      },
      0,
      p.id,
    ).data as Job;
  }
  /**
   * 本段提交时带入的角色音色：只有 Reference 模式且 ComfyUI 工作流有音频列表绑定时才带入。
   * 音色文件缺失时阻止提交并指明角色，避免模型静默丢掉音色参考。
   */
  private segmentVoices(
    workspace: ReturnType<ProjectService['workspace']>,
    segment: Segment,
    mode: Mode,
    workflow: Workflow | undefined,
  ): SegmentVoice[] {
    if (!workflow || !workflowAcceptsAudio(workflow)) return [];
    const { voices } = resolveSegmentVoices({
      mode,
      references: segment.references,
      voiceOverrides: segment.voiceOverrides,
      assets: workspace.assets,
      versions: workspace.assetVersions,
    });
    for (const voice of voices) {
      const version = this.db.require<AssetVersion>('asset_version', voice.voiceVersionId);
      const speaker = workspace.assets.find((asset) => asset.id === voice.speakerAssetId);
      try {
        this.assets.media.resolve(version.fileId);
      } catch {
        throw new StudioError(
          'MISSING_INPUT',
          `${speaker?.name ?? '角色'} 的音色文件不存在，请重新导入。`,
        );
      }
    }
    return voices;
  }
  private parameters(
    snapshot: Job['snapshot'],
    names: string[],
    audioNames: string[] = [],
  ): Record<string, unknown> {
    if (snapshot.tool) {
      const extraEntries = Object.entries(snapshot.tool.extraParams ?? {}).map(
        ([key, value]) => [exposedParamKey(key), value] as const,
      );
      return {
        ...snapshot.videoSpec,
        generationMode: snapshot.mode,
        prompt: snapshot.prompt,
        negativePrompt: snapshot.tool.musicOptions?.negativePrompt ?? '',
        lyrics: snapshot.tool.musicOptions?.lyrics ?? '',
        durationSeconds: snapshot.plannedSeconds,
        seed: snapshot.seed,
        ...Object.fromEntries(extraEntries),
        ...toolMediaParameters(
          snapshot.tool.input,
          snapshot.tool.media,
          names,
          snapshot.tool.kind !== 'h3-video',
        ),
      };
    }
    const referenceSlots = [
      ...snapshot.references,
      ...(snapshot.referenceImageIds ?? []).map((id, index) => ({
        assetVersionId: id,
        role: 'reference',
        slot: snapshot.references.length + index,
      })),
    ];
    const { first, last } = resolveKeyframes(referenceSlots);
    return {
      generationMode: snapshot.mode,
      prompt: snapshot.prompt,
      negativePrompt: '',
      ...snapshot.videoSpec,
      // 旧视频规格没有档位，按默认档位提交，绑定了分辨率映射的工作流仍能取到值。
      resolution: videoResolution(snapshot.videoSpec),
      durationSeconds: snapshot.plannedSeconds,
      seed: snapshot.seed,
      referenceImages: names,
      referenceAudios: audioNames,
      firstFrame:
        snapshot.mode && !['I2VA', 'FL2VA'].includes(snapshot.mode) ? undefined : names[first],
      lastFrame:
        snapshot.mode && !['L2VA', 'FL2VA'].includes(snapshot.mode) ? undefined : names[last],
      ...snapshot.parameters,
    };
  }
  async pauseForShutdown(serviceIds: string[]) {
    for (const id of serviceIds) this.pausedServices.add(id);
    const targets = this.db
      .list<Job>('job')
      .filter(
        (job) =>
          !!job.snapshot.serviceId &&
          serviceIds.includes(job.snapshot.serviceId) &&
          ACTIVE.includes(job.status),
      );
    for (const job of targets) this.update(job, { cancelRequested: true });
    const resume = () => {
      for (const id of serviceIds) this.pausedServices.delete(id);
    };
    try {
      await Promise.allSettled([
        ...serviceIds.flatMap((id) => this.inFlight.get(id) ?? []),
        // 后台下载不占用服务，关机前同样要等它写完本地文件。
        ...targets.flatMap((job) => this.downloads.get(job.id) ?? []),
      ]);
      let uncertain = false;
      for (const target of targets) {
        let job = this.db.require<Job>('job', target.id);
        if (job.status === 'succeeded') continue;
        if (['unknown', 'submitting'].includes(job.status) && !job.remotePromptId) {
          assert(job.snapshot.serviceId, 'INVALID_WORKFLOW');
          const remotePromptId = await new ComfyClient(
            this.settings.resolveComfyForManagement(job.snapshot.serviceId),
          ).findAccepted(job.correlationId);
          if (!remotePromptId) {
            this.update(job, {
              status: 'unknown',
              error: '取消待确认：上次提交结果不明，请在 ComfyUI 核对后重试关机。',
            });
            uncertain = true;
            continue;
          }
          job = this.update(job, { remotePromptId });
        }
        this.update(job, { status: 'interrupted', error: '用户取消此实例的所有任务并关机。' });
      }
      assert(
        !uncertain,
        'CLOUD_SUBMISSION_UNKNOWN',
        '有任务的提交结果尚未确认，已停止后续提交，暂不关机；请核对 ComfyUI 后重试。',
      );
      return resume;
    } catch (error) {
      resume();
      throw error;
    }
  }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const busy = new Set<string>();
      const candidates = this.db.list<Job>('job').filter(isJobFollowUpActive);
      for (const candidate of candidates) {
        const currentCandidate = this.db.require<Job>('job', candidate.id);
        if (!isJobFollowUpActive(currentCandidate)) continue;
        if (candidate.snapshot.videoApi) {
          // 没有远端编号的未知提交只能人工核对；不能再次付费提交，也不占住提供商队列。
          if (
            candidate.status === 'unknown' &&
            !candidate.remotePromptId &&
            !candidate.cancelRequested
          )
            continue;
          const apiKey = `video-api:${candidate.snapshot.videoApi.providerId}`;
          if (this.inFlight.has(apiKey) || busy.has(apiKey)) continue;
          busy.add(apiKey);
          const processing = this.videoApi
            .process(candidate)
            .catch(() => {
              console.error('[视频生成] 后台任务处理异常，请查看任务记录。', candidate.id);
            })
            .finally(() => this.inFlight.delete(apiKey));
          this.inFlight.set(apiKey, processing);
          continue;
        }
        if (candidate.snapshot.imageApi) {
          // 结果不明的任务只保留待核对；它没有可执行步骤，不能阻塞同接口的新任务或下载恢复。
          if (!['created', 'downloading'].includes(candidate.status)) continue;
          const bucketKey = imageApiBucketKey(candidate.snapshot.imageApi);
          const concurrency = resolveImageApiConcurrency(
            this.settings.list().providers,
            candidate.snapshot.imageApi,
          );
          if (!this.imageApiConcurrency.tryAcquire(bucketKey, candidate.id, concurrency)) continue;
          // 按各图片接口配置的并发上限并行调度，不占住 ComfyUI 的轮询循环。
          void this.imageApi
            .process(candidate)
            .catch(() => {
              // 常见失败由执行器持久化；兜底只记录任务标识，避免未捕获异常或认证信息泄漏。
              console.error('[图片生成] 后台任务处理异常，请查看任务记录。', candidate.id);
            })
            .finally(() => this.imageApiConcurrency.release(candidate.id));
          continue;
        }
        const candidateServiceId = candidate.snapshot.serviceId;
        if (!candidateServiceId) continue;
        if (currentCandidate.status === 'downloading') {
          // 结果下载不占用服务，同一服务的下一个任务可以同时上传和提交。
          if (!currentCandidate.cancelRequested) this.startDownload(currentCandidate);
          continue;
        }
        if (
          busy.has(candidateServiceId) ||
          this.pausedServices.has(candidateServiceId) ||
          currentCandidate.cancelRequested
        )
          continue;
        busy.add(candidateServiceId);
        // 平台繁忙后等到约定时间再重新提交；占住该服务，后面的任务保持原有顺序。
        if (
          currentCandidate.nextAttemptAt &&
          Date.parse(currentCandidate.nextAttemptAt) > Date.now()
        )
          continue;
        try {
          const processing = this.process(candidate);
          this.inFlight.set(candidateServiceId, processing);
          await processing;
          const current = this.db.require<Job>('job', candidate.id);
          // 远端已完成并转入后台下载时放开服务，本轮后面的同服务任务即可开始。
          if (current.status === 'downloading') busy.delete(candidateServiceId);
          if (current.remotePromptId && ['queued', 'running'].includes(current.status)) {
            // 当前任务已在服务端排队或执行，趁这段时间准备同一服务的下一个任务。
            const next = candidates.find(
              (item) =>
                item.id !== current.id &&
                item.snapshot.serviceId === candidateServiceId &&
                ['created', 'waiting_instance', 'waiting_service'].includes(item.status) &&
                !item.cancelRequested,
            );
            const onColab =
              candidate.snapshot.execution?.provider === 'colab' && !!this.colab?.endpoint();
            const onXiangong =
              !!this.cloud &&
              !!this.db.get<ComfyService>('comfy_service', candidateServiceId)?.data.cloud;
            if (next && onColab) this.prefetchColabJob(next);
            if (next && onXiangong) this.prefetchXiangongJob(next);
            if (next) this.preUploadJob(next, current);
            if (onColab) this.colab!.resumeStartupDownloads();
          }
        } catch (error) {
          this.recordFailure(candidate.id, error);
        } finally {
          this.inFlight.delete(candidateServiceId);
        }
      }
      // 本轮各服务的提交和轮询都已发出，再等后台下载结束，保持每轮处理完整。
      await Promise.allSettled(this.downloads.values());
      await this.cloud?.afterTick();
    } finally {
      this.ticking = false;
    }
  }
  /** 按错误类型记录任务失败；结果文件问题需要恢复，其余已提交任务转为待核实。 */
  private recordFailure(jobId: string, error: unknown) {
    const e = error as any;
    const current = this.db.require<Job>('job', jobId);
    if (current.followUpStoppedAt) return;
    const resultProblem = [
      'NO_OUTPUT',
      'INVALID_OUTPUT',
      'INVALID_MEDIA',
      'MEDIA_PROCESS_FAILED',
      'OUTPUT_TYPE_MISMATCH',
    ].includes(e.code);
    this.update(current, {
      resultRecoveryNeeded: resultProblem || current.resultRecoveryNeeded,
      status: resultProblem
        ? 'failed'
        : ['submitting', 'unknown', 'queued', 'running', 'downloading'].includes(current.status)
          ? 'unknown'
          : 'failed',
      error: e instanceof StudioError ? e.message : '处理未完成，请检查服务连接和媒体文件。',
    });
  }
  /** 在后台下载远端已完成任务的结果；同一任务只保留一个下载。 */
  private startDownload(job: Job, source?: DownloadSource) {
    if (this.downloads.has(job.id)) return;
    const downloading = this.downloadResults(job, source)
      .catch((error) => this.recordFailure(job.id, error))
      .finally(() => this.downloads.delete(job.id));
    this.downloads.set(job.id, downloading);
  }
  /** RunningHub 服务走平台任务接口，其余服务直接调用 ComfyUI；两者提供相同的方法。 */
  private executionClient(service: ComfyService, workflow: Workflow): ExecutionClient {
    if (!service.runningHub) return new ComfyClient(service);
    assert(this.runningHub, 'RUNNINGHUB_NOT_CONFIGURED', '请先在云 GPU 中配置 RunningHub。');
    // 每个工作流提交到自己在 RunningHub 上的工作流；本地导入的工作流没有编号，提交时提示。
    return this.runningHub.client(workflow.runningHubWorkflowId);
  }
  private jobModelDependencies(job: Job) {
    const snapshot = job.snapshot;
    const workflow = snapshot.workflow;
    if (!workflow) return [];
    // 素材上传只改变远端文件名，提前使用占位名即可按本次绑定解析实际执行的模型节点。
    const media = snapshot.tool
      ? snapshot.tool.media.map((item) => item.name)
      : [...snapshot.references, ...(snapshot.referenceImageIds ?? [])].map(
          (_, index) => 'input-' + index + '.png',
        );
    const voices = (snapshot.voices ?? []).map((_, index) => 'voice-' + index + '.wav');
    const prompt = compileWorkflow(workflow, this.parameters(snapshot, media, voices));
    return taskModelDependencies(workflow, prompt);
  }
  private prepareColabJob(job: Job) {
    assert(this.colab && job.snapshot.workflow, 'COLAB_CONFIG', '缺少 Colab 执行配置。');
    return this.colab.prepareGeneration({
      jobId: job.id,
      target: job.snapshot.execution,
      dependencies: this.jobModelDependencies(job),
      active: () => {
        const current = this.db.get<Job>('job', job.id)?.data;
        return !!current && !current.cancelRequested && isJobFollowUpActive(current);
      },
    });
  }
  private prefetchColabJob(job: Job) {
    try {
      this.prepareColabJob(job);
    } catch {
      // 轮到该任务时由正常入口报告模型或配置问题；预取不能改变正在生成的视频状态。
    }
  }
  private prepareXiangongJob(job: Job, serviceId: string) {
    assert(this.cloud && job.snapshot.workflow, 'CLOUD_CONFIG', '缺少仙宫云执行配置。');
    return this.cloud.prepareGeneration({
      serviceId,
      jobId: job.id,
      dependencies: this.jobModelDependencies(job),
      active: () => {
        const current = this.db.get<Job>('job', job.id)?.data;
        return !!current && !current.cancelRequested && isJobFollowUpActive(current);
      },
    });
  }
  private prefetchXiangongJob(job: Job) {
    try {
      const serviceId = job.snapshot.serviceId;
      if (!serviceId || !this.cloud || !job.snapshot.workflow) return;
      this.cloud.prefetchModels(serviceId, job.id, this.jobModelDependencies(job));
    } catch {
      // 预取失败不改变排队任务状态，轮到该任务时由正常入口处理。
    }
  }
  /** 素材上传目标：Colab 按运行时区分，其余按服务和地址区分；目标变化后预传的文件名不能复用。 */
  private uploadTarget(service: ComfyService, colabRuntimeId?: string) {
    if (service.colab) return 'colab:' + (colabRuntimeId ?? '');
    return service.id + '|' + service.baseUrl;
  }
  private reusablePreparedMedia(job: Job, target: string): JobMedia | undefined {
    const prepared = this.db.require<Job>('job', job.id).preparedMedia;
    if (!prepared || prepared.target !== target) return undefined;
    if (Date.now() - Date.parse(prepared.uploadedAt) > PREPARED_MEDIA_TTL_MS) return undefined;
    return { names: prepared.names, audioNames: prepared.audioNames };
  }
  /** 按不可变快照的顺序上传素材，返回填入工作流的图片和音频文件名。 */
  private async uploadJobMedia(job: Job, client: ExecutionClient): Promise<JobMedia> {
    const names: string[] = [];
    // 工具文件没有项目素材版本；实际上传顺序由不可变快照决定。
    for (const reference of job.snapshot.tool?.media ?? []) {
      const file = this.db.require<MediaFile>('file', reference.fileId);
      assert(file.mime.startsWith(`${reference.kind}/`), 'INVALID_MEDIA', '工具素材类型不正确。');
      names.push(await client.upload(this.assets.media.resolve(file.id), file.mime));
    }
    for (const ref of job.snapshot.references) {
      const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
      assert(version.projectId === job.projectId, 'PROJECT_MISMATCH');
      const file = this.db.require<MediaFile>('file', version.fileId);
      names.push(await client.upload(this.assets.media.resolve(file.id), file.mime));
    }
    for (const { file } of new ReferenceImageService(this.db, this.assets.media).resolve(
      job.projectId,
      job.snapshot.referenceImageIds ?? [],
    )) {
      names.push(await client.upload(this.assets.media.resolve(file.id), file.mime));
    }
    // 参考音频按快照顺序（S1、S2…）上传，与提示词中的 <Audio N> 编号一致。
    const audioNames: string[] = [];
    for (const voice of job.snapshot.voices ?? []) {
      const version = this.db.require<AssetVersion>('asset_version', voice.voiceVersionId);
      assert(version.projectId === job.projectId, 'PROJECT_MISMATCH');
      const file = this.db.require<MediaFile>('file', version.fileId);
      audioNames.push(await client.upload(this.assets.media.resolve(file.id), file.mime));
    }
    return { names, audioNames };
  }
  /**
   * 前一个任务已提交到同一服务后，在后台提前上传下一个任务的素材。
   * 预传失败不改变任务状态，轮到该任务时仍按原流程上传并报告错误。
   */
  private preUploadJob(next: Job, current: Job) {
    const serviceId = next.snapshot.serviceId;
    const workflow = next.snapshot.workflow;
    if (!serviceId || !workflow || this.preUploads.has(next.id)) return;
    if (this.pausedServices.has(serviceId)) return;
    let service: ComfyService;
    try {
      service = this.settings.resolveComfy(serviceId);
    } catch {
      return;
    }
    const target = this.uploadTarget(service, current.colabRuntimeId);
    if (this.reusablePreparedMedia(next, target)) return;
    const uploading = this.uploadJobMedia(next, this.executionClient(service, workflow))
      .then((media) => {
        const latest = this.db.get<Job>('job', next.id)?.data;
        // 上传期间任务可能已取消或已提交，只给仍未提交的任务记录预传结果。
        if (!latest || latest.cancelRequested || !BEFORE_SUBMIT.includes(latest.status)) return;
        this.update(latest, {
          preparedMedia: { target, ...media, uploadedAt: new Date().toISOString() },
        });
      })
      .catch(() => {
        // 网络或服务问题留到正式上传时报告，预传不能让排队任务失败。
      })
      .finally(() => this.preUploads.delete(next.id));
    this.preUploads.set(next.id, uploading);
  }
  private async process(job: Job) {
    const serviceId = job.snapshot.serviceId;
    const workflow = job.snapshot.workflow;
    assert(
      serviceId && workflow && !job.snapshot.imageApi && !job.snapshot.videoApi,
      'INVALID_WORKFLOW',
    );
    let service = this.settings.resolveComfy(serviceId);
    const beforeSubmit = BEFORE_SUBMIT.includes(job.status);
    if (service.colab) {
      if (beforeSubmit) {
        const preparation = this.prepareColabJob(job);
        if (preparation.status !== 'ready') {
          if (
            job.status !== preparation.status ||
            job.preparationDetail !== preparation.detail ||
            job.nextAttemptAt !== preparation.nextAttemptAt
          )
            this.update(job, {
              status: preparation.status,
              preparationDetail: preparation.detail,
              nextAttemptAt: preparation.nextAttemptAt,
            });
          return;
        }
        job = this.update(job, {
          colabRuntimeId: preparation.runtimeId,
          preparationDetail: undefined,
          nextAttemptAt: undefined,
        });
      } else if (!(await this.colab?.reconnectJob(job.colabRuntimeId))) return;
      service = this.settings.resolveComfy(serviceId);
    }
    const client = this.executionClient(service, workflow);
    if (beforeSubmit) {
      if (this.cloud && service.cloud) {
        if (!job.resourceStartedAt) {
          this.cloud.armAutoShutdown(serviceId);
          job = this.update(job, { resourceStartedAt: new Date().toISOString() });
        }
        const preparation = await this.cloud.prepare(serviceId, job.resourceStartedAt);
        if (preparation !== 'ready') {
          // 平台暂无 GPU 时任务一直排队等待，不算启动超时；拿到 GPU 后从那时起重新计 15 分钟。
          if (this.cloud.isWaitingForGpu(serviceId)) {
            this.update(job, {
              status: preparation,
              startTimeoutFrom: new Date().toISOString(),
              error: undefined,
            });
            return;
          }
          const startTimeoutFrom = job.startTimeoutFrom ?? job.resourceStartedAt!;
          assert(
            Date.now() - Date.parse(startTimeoutFrom) < 15 * 60 * 1000,
            'CLOUD_START_TIMEOUT',
            '等待实例或 ComfyUI 就绪超过 15 分钟，请在云 GPU 中检查状态。',
          );
          this.update(job, { status: preparation, error: undefined });
          return;
        }
        const comfyPreparation = this.prepareXiangongJob(job, serviceId);
        if (comfyPreparation.status !== 'ready') {
          if (
            job.status !== comfyPreparation.status ||
            job.preparationDetail !== comfyPreparation.detail ||
            job.error !== undefined
          ) {
            this.update(job, {
              status: comfyPreparation.status,
              preparationDetail: comfyPreparation.detail,
              error: undefined,
            });
          }
          return;
        }
        if (job.preparationDetail) {
          job = this.update(job, { preparationDetail: undefined });
        }
      }
      job = this.update(job, { status: 'uploading', error: undefined });
      // 排队期间可能已预传素材；同一目标且未过期时直接提交，省去上传等待。
      await this.preUploads.get(job.id);
      const prepared = this.reusablePreparedMedia(
        job,
        this.uploadTarget(service, job.colabRuntimeId),
      );
      const { names, audioNames } = prepared ?? (await this.uploadJobMedia(job, client));
      const prompt = compileWorkflow(workflow, this.parameters(job.snapshot, names, audioNames));
      if (this.db.require<Job>('job', job.id).cancelRequested) return;
      job = this.update(job, { status: 'submitting' });
      try {
        const remotePromptId = await client.submit(
          service.colab || service.cloud ? colabPrompt(prompt, workflow.outputNodes) : prompt,
          job.correlationId,
        );
        this.update(job, { remotePromptId, status: 'queued', nextAttemptAt: undefined });
      } catch (error) {
        const e = error as any;
        // 平台明确表示资源或并发已满、任务未被接受：保持等待，稍后重新提交。
        if (e.code === 'REMOTE_BUSY') {
          this.update(job, {
            status: 'waiting_service',
            nextAttemptAt: new Date(Date.now() + REMOTE_BUSY_RETRY_MS).toISOString(),
            error: e.message,
          });
          return;
        }
        if (prepared && e.code === 'COMFY_REJECTED') {
          // 预传文件可能已被服务清理；丢弃预传结果，下一轮重新上传后再提交一次。
          this.update(job, { status: 'created', preparedMedia: undefined, error: undefined });
          return;
        }
        this.update(job, {
          status: e.code === 'COMFY_REJECTED' ? 'failed' : 'unknown',
          error: e.message,
        });
      }
      return;
    }
    if (!job.remotePromptId) {
      const id = await client.findAccepted(job.correlationId);
      if (
        this.db.require<Job>('job', job.id).followUpStoppedAt ||
        this.db.require<Job>('job', job.id).cancelRequested
      ) {
        // 核查请求可能早于停止操作；迟到编号只补全历史，不能恢复轮询或下载。
        if (id) this.update(job, { remotePromptId: id });
        return;
      }
      if (!id) {
        this.update(job, {
          status: 'unknown',
          error: '尚无法确认服务是否接受任务，请核对服务队列，系统不会重复提交。',
        });
        return;
      }
      job = this.update(job, { remotePromptId: id, status: 'queued', error: undefined });
    }
    const remote = await client.query(job.remotePromptId!);
    if (
      this.db.require<Job>('job', job.id).followUpStoppedAt ||
      this.db.require<Job>('job', job.id).cancelRequested
    )
      return;
    if (remote.state === 'failed') {
      this.update(job, {
        status: 'failed',
        error: remote.error ?? 'ComfyUI 执行失败，请检查服务日志中的报错节点和模型依赖。',
      });
      return;
    }
    if (remote.state === 'missing') {
      // 服务能连上，但队列和历史里都没有：多半是 ComfyUI 重启过。任务无法再核实，
      // 标记失败并放开同一服务的队列；不自动重新提交，避免重复付费。
      this.update(job, {
        status: 'failed',
        error: service.runningHub
          ? 'RunningHub 找不到这个任务（可能已过期或被清理），请重新生成本段。'
          : 'ComfyUI 的队列和历史里都找不到这个任务（服务可能重启过），请重新生成本段。',
      });
      return;
    }
    if (remote.state !== 'completed') {
      this.update(job, {
        status: remote.state === 'unknown' ? 'unknown' : remote.state,
        error: remote.state === 'unknown' ? '正在核对队列与历史，请勿重复提交。' : undefined,
      });
      return;
    }
    const outputs = client.outputs(remote.history, workflow.outputNodes);
    assert(outputs.length, 'NO_OUTPUT', '任务已结束，但所选输出节点没有媒体结果。');
    // 结果转入后台下载，同一服务的下一个任务可以同时上传和提交。
    job = this.update(job, { status: 'downloading' });
    this.startDownload(job, { client, outputs });
  }
  /** 重启后接着下载时没有现成的输出列表，重新查询远端；结果不明时交回正常核查流程。 */
  private async queryOutputs(job: Job): Promise<DownloadSource | undefined> {
    const serviceId = job.snapshot.serviceId;
    const workflow = job.snapshot.workflow;
    assert(serviceId && workflow && job.remotePromptId, 'INVALID_WORKFLOW');
    if (this.settings.resolveComfy(serviceId).colab) {
      if (!(await this.colab?.reconnectJob(job.colabRuntimeId))) return undefined;
    }
    const client = this.executionClient(this.settings.resolveComfy(serviceId), workflow);
    const remote = await client.query(job.remotePromptId);
    if (remote.state !== 'completed') {
      this.update(job, { status: 'unknown', error: '正在核对队列与历史，请勿重复提交。' });
      return undefined;
    }
    const outputs = client.outputs(remote.history, workflow.outputNodes);
    assert(outputs.length, 'NO_OUTPUT', '任务已结束，但所选输出节点没有媒体结果。');
    return { client, outputs };
  }
  /** 下载远端结果并登记为生成结果；已登记的输出直接复用，中断后可重复执行。 */
  private async downloadResults(job: Job, source?: DownloadSource) {
    const workflow = job.snapshot.workflow;
    assert(workflow, 'INVALID_WORKFLOW');
    const resolved = source ?? (await this.queryOutputs(job));
    if (!resolved) return;
    const { client, outputs } = resolved;
    await mkdir(this.assets.media.root, { recursive: true });
    const ids: string[] = [];
    for (const out of outputs) {
      const remoteOutput = JSON.stringify(out),
        existing = this.db
          .list<GenerationResult>('result', job.id)
          .find((r) => r.remoteOutput === remoteOutput);
      if (existing) {
        this.assets.media.resolve(existing.fileId);
        ids.push(existing.id);
        continue;
      }
      const extension = extname(out.filename).toLowerCase();
      assert(
        [
          '.mp4',
          '.webm',
          '.mov',
          '.mkv',
          '.png',
          '.jpg',
          '.jpeg',
          '.webp',
          '.gif',
          '.wav',
          '.mp3',
          '.flac',
          '.ogg',
          '.m4a',
          '.aac',
        ].includes(extension),
        'INVALID_OUTPUT',
      );
      const path = join(this.assets.media.root, randomUUID() + extension),
        temp = path + '.part';
      try {
        await client.download(out, temp);
        const audio = workflow.outputType === 'audio' ? await probeAudioSource(temp) : undefined;
        const info = audio
          ? { ...audio, width: 0, height: 0, fps: 0, videoCodec: '' }
          : await probeMedia(temp);
        if (this.db.require<Job>('job', job.id).cancelRequested) return;
        const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension);
        assert(
          workflow.outputType === 'audio'
            ? ['.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aac'].includes(extension) &&
                !!audio?.hasAudio &&
                audio.durationSeconds > 0
            : workflow.outputType === 'image'
              ? isImage
              : !isImage && info.durationSeconds > 0,
          'OUTPUT_TYPE_MISMATCH',
          '工作流输出与声明的图片、视频或音频类型不一致，请检查输出节点。',
        );
        await rename(temp, path);
        const file = await this.assets.media.register(
          path,
          undefined,
          this.assets.media.owner(job),
        );
        if (this.db.require<Job>('job', job.id).cancelRequested) return;
        this.db.transaction(() => {
          const result = this.db.put(
            'result',
            randomUUID(),
            {
              jobId: job.id,
              videoId: job.videoId,
              segmentId: job.segmentId,
              assetId: job.assetId,
              projectId: job.projectId,
              fileId: file.id,
              info,
              remoteOutput,
            },
            0,
            job.id,
          ).data as GenerationResult;
          ids.push(result.id);
          if (job.assetId) this.assets.addFileVersion(job.assetId, file.id, job.id);
          job = this.update(job, { resultIds: [...ids] });
        });
      } finally {
        await unlink(temp).catch(() => {});
      }
    }
    this.update(job, {
      status: 'succeeded',
      resultIds: ids,
      error: undefined,
      resultRecoveryNeeded: false,
    });
  }
  async refresh() {
    await this.tick();
    return { refreshed: true };
  }
}
