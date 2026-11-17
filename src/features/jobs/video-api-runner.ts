import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  StudioError,
  type AssetVersion,
  type GenerationResult,
  type Job,
  type MediaFile,
} from '../../shared/domain';
import type { AssetService } from '../assets/service';
import type { SettingsService } from '../settings/service';
import { probeMedia } from '../media/process';
import { OpenAiVideoClient, type VideoApiStatus } from './openai-video-client';

/** 视频 API 保存远端任务编号后只轮询和下载；无编号的中断提交不能自动重试。 */
export class VideoApiJobRunner {
  private controllers = new Set<AbortController>();
  private taskControllers = new Map<string, AbortController>();
  cancel(jobId: string) {
    this.taskControllers.get(jobId)?.abort();
  }
  private disposed = false;

  constructor(
    private db: StudioDb,
    private assets: AssetService,
    private settings: SettingsService,
    private update: (job: Job, patch: Partial<Job>) => Job,
  ) {}

  recover(job: Job) {
    if (['created', 'succeeded', 'failed', 'interrupted'].includes(job.status)) return;
    if (job.remotePromptId) {
      this.update(job, {
        status: job.status === 'downloading' ? 'downloading' : 'queued',
        error: undefined,
      });
    } else {
      this.update(job, {
        status: 'unknown',
        error: '上次视频提交结果不明，请在提供商核对；系统不会自动重新提交。',
      });
    }
  }

  retry(job: Job) {
    assert(
      !job.followUpStoppedAt && !job.cancelRequested,
      'JOB_FOLLOW_UP_STOPPED',
      '此任务已停止跟进，请在提供商核对结果。',
    );
    assert(
      job.snapshot.videoApi &&
        job.remotePromptId &&
        job.resultRecoveryNeeded &&
        ['failed', 'unknown'].includes(job.status),
      'NO_RECOVERY',
      '当前没有可重新下载的视频结果。',
    );
    return this.update(job, { status: 'downloading', error: undefined });
  }

  private stopped(job: Job) {
    const current = this.db.require<Job>('job', job.id);
    return this.disposed || !!current.followUpStoppedAt || !!current.cancelRequested;
  }

  async process(initialJob: Job) {
    if (this.disposed || !initialJob.snapshot.videoApi) return;
    let job = this.db.require<Job>('job', initialJob.id);
    if (job.followUpStoppedAt) return;
    if (job.cancelRequested) {
      this.update(job, {
        status: job.remotePromptId || job.status === 'created' ? 'interrupted' : 'unknown',
        followUpStoppedAt: new Date().toISOString(),
        error: job.remotePromptId
          ? '已停止本地跟进，远端视频可能仍在运行，请在提供商核对。'
          : '已停止后续提交，请在提供商核对上次请求。',
      });
      return;
    }
    const target = job.snapshot.videoApi!;
    const controller = new AbortController();
    this.controllers.add(controller);
    this.taskControllers.set(job.id, controller);
    try {
      const provider = this.settings.resolveProvider(target.providerId);
      // 排队后改成另一地址时，既不提交也不把当前凭据发送给旧地址查询或下载。
      assert(
        provider.baseUrl === target.baseUrl,
        'VIDEO_PROVIDER_CHANGED',
        '视频提供商配置已改变，请恢复原地址后查询结果，或重新创建任务。',
      );
      const client = new OpenAiVideoClient(provider);
      let remote: VideoApiStatus;
      if (!job.remotePromptId) {
        if (job.status !== 'created') return;
        assert(
          job.snapshot.mode === 'T2VA' || job.snapshot.mode === 'I2VA',
          'MODE_MISMATCH',
          '此视频接口仅支持文生视频和首帧图生视频。',
        );
        assert(
          job.snapshot.references.length === (job.snapshot.mode === 'I2VA' ? 1 : 0),
          'REFERENCE_LIMIT',
          '视频接口仅支持一张首帧图片，不能忽略或合并其他参考图。',
        );
        const reference = job.snapshot.references[0];
        const version = reference
          ? this.db.require<AssetVersion>('asset_version', reference.assetVersionId)
          : undefined;
        const file = version ? this.db.require<MediaFile>('file', version.fileId) : undefined;
        const referenceInput = file
          ? { path: this.assets.media.resolve(file.id), mime: file.mime }
          : undefined;
        const request = await client.prepare({
          model: target.model,
          prompt: job.snapshot.prompt,
          seconds: job.snapshot.plannedSeconds,
          size: target.size,
          timeoutMs: target.timeoutMs,
          reference: referenceInput,
          signal: controller.signal,
        });
        if (this.stopped(job)) return;
        // 直到首帧完成读取和校验才标记提交；这之前失败可以确定没有远端任务。
        job = this.update(job, { status: 'submitting', error: undefined });
        remote = await client.submit(request, target.timeoutMs, controller.signal);
        // 即使用户刚停止跟进，迟到的编号也要写回历史，但不能恢复后续查询或下载。
        job = this.update(job, { remotePromptId: remote.id, progress: remote.progress });
        if (this.stopped(job)) return;
      } else if (job.status === 'downloading') {
        remote = { id: job.remotePromptId, state: 'completed' };
      } else {
        remote = await client.query(job.remotePromptId, target.timeoutMs, controller.signal);
        if (this.stopped(job)) return;
      }
      if (remote.state === 'failed') {
        this.update(job, {
          status: 'failed',
          error: '视频服务生成失败，请在提供商查看任务详情。',
          resultRecoveryNeeded: false,
        });
        return;
      }
      if (remote.state !== 'completed') {
        this.update(job, {
          status: remote.state,
          progress: remote.progress,
          error:
            remote.state === 'unknown'
              ? '服务返回了未识别的任务状态，正在核对，请勿重复提交。'
              : undefined,
        });
        return;
      }
      job = this.update(job, {
        status: 'downloading',
        progress: 100,
        resultRecoveryNeeded: true,
        error: undefined,
      });
      const remoteOutput = `video-api:${remote.id}`;
      const existing = this.db
        .list<GenerationResult>('result', job.id)
        .find((result) => result.remoteOutput === remoteOutput);
      if (existing) {
        this.assets.media.resolve(existing.fileId);
        this.update(job, {
          status: 'succeeded',
          resultIds: [existing.id],
          resultRecoveryNeeded: false,
          error: undefined,
        });
        return;
      }
      await mkdir(this.assets.media.root, { recursive: true });
      const path = join(this.assets.media.root, randomUUID() + '.mp4');
      const temporaryPath = path + '.part';
      try {
        await client.download(remote.id, temporaryPath, target.timeoutMs, controller.signal);
        if (this.stopped(job)) return;
        const info = await probeMedia(temporaryPath);
        assert(
          info.width > 0 &&
            info.height > 0 &&
            !!info.videoCodec &&
            info.videoCodec !== 'none' &&
            info.durationSeconds > 0,
          'OUTPUT_TYPE_MISMATCH',
          '视频接口返回的文件没有有效视频时长，请核对服务结果。',
        );
        if (this.stopped(job)) return;
        await rename(temporaryPath, path);
        const file = await this.assets.media.register(
          path,
          undefined,
          this.assets.media.owner(job),
        );
        if (this.stopped(job)) return;
        this.db.transaction(() => {
          const result = this.db.put(
            'result',
            randomUUID(),
            {
              jobId: job.id,
              projectId: job.projectId,
              videoId: job.videoId,
              segmentId: job.segmentId,
              fileId: file.id,
              info,
              remoteOutput,
            },
            0,
            job.id,
          ).data as GenerationResult;
          this.update(job, {
            status: 'succeeded',
            resultIds: [result.id],
            resultRecoveryNeeded: false,
            progress: 100,
            error: undefined,
          });
        });
      } finally {
        await unlink(temporaryPath).catch(() => {});
      }
    } catch (error) {
      if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
      const current = this.db.require<Job>('job', job.id);
      if (current.followUpStoppedAt) return;
      const downloading = current.status === 'downloading';
      const rejected = error instanceof StudioError && error.code === 'VIDEO_REJECTED';
      const failedBeforeSubmit = current.status === 'created';
      this.update(current, {
        status: downloading || rejected || failedBeforeSubmit ? 'failed' : 'unknown',
        resultRecoveryNeeded: downloading && !!current.remotePromptId,
        error: downloading
          ? '视频已生成，但下载或保存未完成，可重新下载；不会重复生成。'
          : error instanceof StudioError
            ? error.message
            : failedBeforeSubmit
              ? '视频提交前准备素材失败，请检查首帧文件是否存在且可读取。'
              : current.remotePromptId
                ? '查询视频任务失败，将继续核对原任务；系统不会重复提交。'
                : '无法确认视频服务是否接受请求，请在提供商核对；系统不会自动重新提交。',
      });
    } finally {
      this.controllers.delete(controller);
      this.taskControllers.delete(job.id);
    }
  }

  stop() {
    this.disposed = true;
    for (const controller of this.controllers) controller.abort();
  }
}
