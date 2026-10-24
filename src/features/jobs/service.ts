import { assembleAssetImagePrompt } from '../../shared/asset-image-prompt';
import type { CloudService } from '../cloud/service';
import { assertBoardPlanSource } from '../storyboard/plan-source';
import { assertStoryboardSource } from '../storyboard/continuation';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { assertMode, assertModeInputs, modeReferences } from '../../shared/generation-modes';
import { resolveKeyframes } from './keyframes';
import { assertContinuationSource, firstSourceIdentity } from '../continuous/dependencies';
import { PromptPresetService } from '../prompts/preset-service';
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
  type Workflow,
  type Project,
  type Segment,
  type Video,
  type Asset,
  type AssetVersion,
  type MediaFile,
  type GenerationResult,
  type Mode,
} from '../../shared/domain';
import { compileWorkflow } from '../workflows/compiler';
import { ComfyClient } from './comfy-client';
import { probeMedia } from '../media/process';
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
  private ticking = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private assets: AssetService,
    private settings: SettingsService,
    private notify: (event: unknown) => void,
    private cloud?: CloudService,
  ) {}
  start() {
    for (const j of this.db.list<Job>('job'))
      if (j.cancelRequested && ACTIVE.includes(j.status))
        this.update(j, {
          status:
            !j.remotePromptId && ['submitting', 'unknown'].includes(j.status)
              ? 'unknown'
              : 'interrupted',
          error: '取消任务流程已中断，后续提交已停止，请核对实例后重试关机。',
        });
      else if (['uploading', 'submitting'].includes(j.status))
        this.update(j, { status: j.status === 'submitting' ? 'unknown' : 'created' });
    this.timer = setInterval(() => void this.tick(), 2000);
    void this.tick();
  }
  stop() {
    clearInterval(this.timer);
  }
  private update(job: Job, patch: Partial<Job>): Job {
    const current = this.db.require<Job>('job', job.id),
      saved = this.db.put('job', job.id, { ...current, ...patch }, current.revision).data;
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
  }): Job[] {
    const w = this.projects.workspace(input.videoId),
      continuous = w.video.productionMode === 'continuous';
    assert(
      continuous
        ? w.video.brief.trim()
        : w.video.stageStates.plan === 'confirmed' || w.video.stageStates.assets === 'confirmed',
      'PLAN_UNCONFIRMED',
      continuous ? '请先填写创意。' : '请先确认生成方案。',
    );
    assert(
      input.segmentIds.length > 0 && new Set(input.segmentIds).size === input.segmentIds.length,
      'INVALID_SEGMENTS',
    );
    if (continuous)
      assert(input.segmentIds.length === 1, 'INVALID_SEGMENTS', '持续镜头每次只生成当前一段。');
    return this.db.transaction(() =>
      input.segmentIds.map((id) => {
        const s = w.segments.find((s) => s.id === id);
        assert(s, 'VIDEO_MISMATCH');
        if (!continuous) {
          assertBoardPlanSource(this.db, s);
          assert(
            s.confirmedRevision === s.revision,
            'PLAN_UNCONFIRMED',
            '当前段落有修改，请重新确认方案。',
          );
          assertStoryboardSource(this.db, s);
        } else {
          assertContinuationSource(this.db, s);
          if (s.continuationSource)
            assert(
              s.generationMode === 'I2VA' &&
                s.references.length === 1 &&
                s.references[0].assetVersionId === s.continuationSource.assetVersionId &&
                s.references[0].role === 'first_frame',
              'SOURCE_RESULT_CHANGED',
              '请重新准备接续帧。',
            );
          else
            assert(
              s.order === 0,
              'SOURCE_REQUIRED',
              '请先采用上一段结果，再选择接续帧作为本段起始图。',
            );
        }
        const mode = s.generationMode ?? (input.workflowIds ? 'T2VA' : input.mode);
        assertMode(mode);
        if (s.generationMode && input.mode && !input.workflowIds)
          assert(
            input.mode === s.generationMode,
            'MODE_MISMATCH',
            '本次类型与段落类型不同，请先修改段落生成类型并核对提示词。',
          );
        const resolved = resolveStoredVideoSettings(
            this.db,
            w.video,
            w.project,
            input.workflowIds?.[mode] ?? input.workflowId,
          ),
          workflowId = resolved.workflowId,
          original = workflowId ? this.db.require<Workflow>('workflow', workflowId) : undefined,
          workflow = original ? { ...original, promptProfileId: resolved.profileId } : undefined;
        assert(workflow, 'WORKFLOW_NOT_CONFIGURED', '请为当前段落类型选择视频工作流。');
        assert(
          workflow.enabled && workflow.outputType === 'video' && workflow.modes.includes(mode),
          'MODE_MISMATCH',
          '所选工作流不支持当前段落类型，请选择兼容的工作流。',
        );
        if (continuous) {
          const profile = new PromptPresetService(this.db)
            .getVideo(w.video.id)
            .bundle.profiles.find((p) => p.id === workflow.promptProfileId);
          assert(
            profile?.outputType === 'video' &&
              profile.modes.includes(mode) &&
              profile.guides[mode]?.trim(),
            'PROFILE_NOT_FOUND',
            '请为工作流选择兼容的提示词模型规范。',
          );
        }
        const active = this.db
          .list<Job>('job')
          .find((j) => j.segmentId === id && ACTIVE.includes(j.status));
        assert(!active, 'JOB_ACTIVE', '此段落已有任务，请在历史中查看状态。');
        assert(
          s.plannedSeconds <= workflow.maxSeconds &&
            s.plannedSeconds >= (workflow.minSeconds ?? 0) &&
            s.plannedSeconds > 0,
          'INVALID_DURATION',
          '段落时长超出工作流限制，请重新规划。',
        );
        assert(
          !workflow.durationOptions.length || workflow.durationOptions.includes(s.plannedSeconds),
          'INVALID_DURATION',
          '工作流不支持此段落时长，请重新规划。',
        );
        assertModeInputs(mode, s.references);
        const references = modeReferences(mode, s.references);
        assert(
          references.length <= workflow.maxReferences,
          'REFERENCE_LIMIT',
          '参考图数量超过工作流限制。',
        );
        for (const ref of references) {
          const version = this.db.get<AssetVersion>('asset_version', ref.assetVersionId)?.data;
          const asset = version ? this.db.get<Asset>('asset', version.assetId)?.data : undefined;
          assert(
            version?.projectId === w.project.id &&
              asset &&
              (!asset.videoId || asset.videoId === w.video.id),
            'PROJECT_MISMATCH',
            '引用素材不属于当前项目或已不可用。',
          );
          assert(
            this.db.get<MediaFile>('file', version.fileId)?.data.mime.startsWith('image/'),
            'MISSING_INPUT',
            '当前类型需要有效的图片素材。',
          );
        }
        const prompt = s.prompts[s.prompts.submitLanguage];
        assert(prompt.trim(), 'EMPTY_PROMPT');
        const snapshot = {
          mode,
          workflow: structuredClone(workflow),
          serviceId: this.settings.generationServiceId(workflow.serviceId),
          execution: this.settings.generationTarget(workflow.serviceId),
          videoSpec: structuredClone(w.video.spec),
          prompt,
          prompts: structuredClone(s.prompts),
          description: s.description,
          references: structuredClone(references),
          plannedSeconds: s.plannedSeconds,
          seed: randomInt(0, 2147483647),
          ...(s.continuationSource
            ? { continuationSource: structuredClone(s.continuationSource) }
            : continuous
              ? { firstSource: structuredClone(firstSourceIdentity(w.video, s)) }
              : {}),
        };
        compileWorkflow(
          workflow,
          this.parameters(
            snapshot,
            references.map((_, i) => `input-${i}.png`),
          ),
        );
        return this.db.put(
          'job',
          randomUUID(),
          {
            projectId: w.project.id,
            videoId: w.video.id,
            segmentId: id,
            status: 'created',
            snapshot,
            correlationId: randomUUID(),
            sourceRevision: s.revision,
            resultIds: [],
          },
          0,
          id,
        ).data as Job;
      }),
    );
  }
  generateAsset(input: {
    assetId: string;
    videoId?: string;
    references?: import('../../shared/domain').AssetRef[];
    parameters?: Record<string, unknown>;
  }): Job {
    const a = this.db.require<Asset>('asset', input.assetId),
      p = this.db.require<Project>('project', a.projectId),
      workflow = p.imageWorkflowId
        ? this.db.require<Workflow>('workflow', p.imageWorkflowId)
        : undefined;
    assert(
      workflow && workflow.enabled && workflow.outputType === 'image',
      'WORKFLOW_NOT_CONFIGURED',
      '请在项目设置中选择图片工作流。',
    );
    assert(!a.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(a.prompt.trim(), 'EMPTY_PROMPT', '请先编辑并确认素材提示词。');
    assert(
      !this.db.list<Job>('job').some((j) => j.assetId === a.id && ACTIVE.includes(j.status)),
      'JOB_ACTIVE',
    );
    const videoId = input.videoId ?? a.videoId,
      video = videoId ? this.db.require<Video>('video', videoId) : undefined;
    assert(!video || video.projectId === p.id, 'PROJECT_MISMATCH');
    assert(!a.videoId || a.videoId === videoId, 'VIDEO_MISMATCH');
    const references =
      input.references ??
      (a.sourceAssetVersionId
        ? [{ assetVersionId: a.sourceAssetVersionId, role: a.type, slot: 0 }]
        : []);
    assert(
      references.length <= workflow.maxReferences,
      'REFERENCE_LIMIT',
      '图片工作流支持的参考图数量不足，请调整工作流或引用素材。',
    );
    for (const [i, ref] of references.entries()) {
      const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId),
        source = this.db.require<Asset>('asset', version.assetId);
      assert(
        version.projectId === p.id && (!source.videoId || source.videoId === videoId),
        'PROJECT_MISMATCH',
      );
      assert(
        this.db.require<MediaFile>('file', version.fileId).mime.startsWith('image/'),
        'INVALID_MEDIA',
      );
      assert(
        workflow.mappings.some(
          (m) =>
            (m.source === 'referenceImages' && (m.referenceIndex ?? 0) === i) ||
            (m.source === 'firstFrame' && i === 0) ||
            (m.source === 'lastFrame' && i === references.length - 1),
        ),
        'REFERENCE_BINDING_REQUIRED',
        `图片工作流未绑定第 ${i + 1} 张参考图，请在工作流设置中配置图片输入。`,
      );
    }
    const prompt = assembleAssetImagePrompt({ type: a.type, prompt: a.prompt, project: p, video });
    const parameters =
      input.parameters && a.type !== 'frame' ? { ...input.parameters, prompt } : input.parameters;
    const snapshot = {
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId),
      videoSpec: structuredClone(video?.spec ?? p.defaultSpec),
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh' as const, syncState: 'synced' as const },
      description: a.description,
      references: structuredClone(references),
      plannedSeconds: 0,
      seed: randomInt(0, 2147483647),
      parameters,
    };
    compileWorkflow(
      workflow,
      this.parameters(
        snapshot,
        references.map((_, i) => `input-${i}.png`),
      ),
    );
    return this.db.put(
      'job',
      randomUUID(),
      {
        assetId: a.id,
        videoId,
        projectId: p.id,
        status: 'created',
        snapshot,
        correlationId: randomUUID(),
        sourceRevision: a.revision,
        resultIds: [],
      },
      0,
      a.id,
    ).data as Job;
  }
  trial(input: {
    projectId: string;
    workflowId: string;
    parameters: Record<string, unknown>;
    references?: { assetVersionId: string; role: string; slot: number }[];
  }): Job {
    const p = this.db.require<Project>('project', input.projectId),
      workflow = this.db.require<Workflow>('workflow', input.workflowId),
      prompt = String(input.parameters.prompt ?? '');
    assert(workflow.enabled, 'WORKFLOW_DISABLED', '工作流已移除，请重新选择。');
    assert(prompt.trim(), 'EMPTY_PROMPT');
    const snapshot = {
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId),
      videoSpec: structuredClone(p.defaultSpec),
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh' as const, syncState: 'synced' as const },
      description: '工作流试运行',
      references: input.references ?? [],
      plannedSeconds: Number(input.parameters.durationSeconds ?? Math.min(5, workflow.maxSeconds)),
      seed: randomInt(0, 2147483647),
      parameters: input.parameters,
    };
    compileWorkflow(
      workflow,
      this.parameters(
        snapshot,
        snapshot.references.map((_, i) => `input-${i}.png`),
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
  private parameters(snapshot: Job['snapshot'], names: string[]): Record<string, unknown> {
    const { first, last } = resolveKeyframes(snapshot.references);
    return {
      generationMode: snapshot.mode,
      prompt: snapshot.prompt,
      negativePrompt: '',
      ...snapshot.videoSpec,
      durationSeconds: snapshot.plannedSeconds,
      seed: snapshot.seed,
      referenceImages: names,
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
      .filter((job) => serviceIds.includes(job.snapshot.serviceId) && ACTIVE.includes(job.status));
    for (const job of targets) this.update(job, { cancelRequested: true });
    const resume = () => {
      for (const id of serviceIds) this.pausedServices.delete(id);
    };
    try {
      await Promise.allSettled(serviceIds.flatMap((id) => this.inFlight.get(id) ?? []));
      let uncertain = false;
      for (const target of targets) {
        let job = this.db.require<Job>('job', target.id);
        if (job.status === 'succeeded') continue;
        if (['unknown', 'submitting'].includes(job.status) && !job.remotePromptId) {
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
      for (const candidate of this.db.list<Job>('job').filter((j) => ACTIVE.includes(j.status))) {
        if (
          busy.has(candidate.snapshot.serviceId) ||
          this.pausedServices.has(candidate.snapshot.serviceId) ||
          this.db.require<Job>('job', candidate.id).cancelRequested ||
          !ACTIVE.includes(this.db.require<Job>('job', candidate.id).status)
        )
          continue;
        busy.add(candidate.snapshot.serviceId);
        try {
          const processing = this.process(candidate);
          this.inFlight.set(candidate.snapshot.serviceId, processing);
          await processing;
        } catch (error) {
          const e = error as any;
          const current = this.db.require<Job>('job', candidate.id);
          this.update(current, {
            resultRecoveryNeeded:
              [
                'NO_OUTPUT',
                'INVALID_OUTPUT',
                'INVALID_MEDIA',
                'MEDIA_PROCESS_FAILED',
                'OUTPUT_TYPE_MISMATCH',
              ].includes(e.code) || current.resultRecoveryNeeded,
            status: [
              'NO_OUTPUT',
              'INVALID_OUTPUT',
              'INVALID_MEDIA',
              'MEDIA_PROCESS_FAILED',
              'OUTPUT_TYPE_MISMATCH',
            ].includes(e.code)
              ? 'failed'
              : ['submitting', 'unknown', 'queued', 'running', 'downloading'].includes(
                    current.status,
                  )
                ? 'unknown'
                : 'failed',
            error: e instanceof StudioError ? e.message : '处理未完成，请检查服务连接和媒体文件。',
          });
        } finally {
          this.inFlight.delete(candidate.snapshot.serviceId);
        }
      }
      await this.cloud?.afterTick();
    } finally {
      this.ticking = false;
    }
  }
  private async process(job: Job) {
    const service = this.settings.resolveComfy(job.snapshot.serviceId),
      client = new ComfyClient(service);
    if (['created', 'waiting_instance', 'waiting_service', 'uploading'].includes(job.status)) {
      if (this.cloud && service.cloud) {
        if (!job.resourceStartedAt) {
          this.cloud.armAutoShutdown(job.snapshot.serviceId);
          job = this.update(job, { resourceStartedAt: new Date().toISOString() });
        }
        const preparation = await this.cloud.prepare(job.snapshot.serviceId);
        if (preparation !== 'ready') {
          assert(
            Date.now() - Date.parse(job.resourceStartedAt!) < 15 * 60 * 1000,
            'CLOUD_START_TIMEOUT',
            '等待实例或 ComfyUI 就绪超过 15 分钟，请在云 GPU 中检查状态。',
          );
          this.update(job, { status: preparation, error: undefined });
          return;
        }
      }
      job = this.update(job, { status: 'uploading', error: undefined });
      const names: string[] = [];
      for (const ref of job.snapshot.references) {
        const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
        assert(version.projectId === job.projectId, 'PROJECT_MISMATCH');
        const file = this.db.require<MediaFile>('file', version.fileId);
        names.push(await client.upload(this.assets.media.resolve(file.id), file.mime));
      }
      const prompt = compileWorkflow(job.snapshot.workflow, this.parameters(job.snapshot, names));
      job = this.update(job, { status: 'submitting' });
      try {
        const remotePromptId = await client.submit(prompt, job.correlationId);
        this.update(job, { remotePromptId, status: 'queued' });
      } catch (error) {
        const e = error as any;
        this.update(job, {
          status: e.code === 'COMFY_REJECTED' ? 'failed' : 'unknown',
          error: e.message,
        });
      }
      return;
    }
    if (!job.remotePromptId) {
      const id = await client.findAccepted(job.correlationId);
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
    if (remote.state === 'failed') {
      this.update(job, {
        status: 'failed',
        error: 'ComfyUI 执行失败，请检查服务日志中的报错节点和模型依赖。',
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
    const outputs = client.outputs(remote.history, job.snapshot.workflow.outputNodes);
    assert(outputs.length, 'NO_OUTPUT', '任务已结束，但所选输出节点没有媒体结果。');
    job = this.update(job, { status: 'downloading' });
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
        ['.mp4', '.webm', '.mov', '.mkv', '.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(
          extension,
        ),
        'INVALID_OUTPUT',
      );
      const path = join(this.assets.media.root, randomUUID() + extension),
        temp = path + '.part';
      try {
        await client.download(out, temp);
        const info = await probeMedia(temp);
        const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension);
        assert(
          job.snapshot.workflow.outputType === 'image'
            ? isImage
            : !isImage && info.durationSeconds > 0,
          'OUTPUT_TYPE_MISMATCH',
          '工作流输出与声明的图片/视频类型不一致，请检查输出节点。',
        );
        await rename(temp, path);
        const file = await this.assets.media.register(path);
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
