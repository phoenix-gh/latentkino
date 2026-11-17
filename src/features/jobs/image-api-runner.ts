import { ReferenceImageService } from '../assets/reference-image-service';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
import { OpenAiImageClient, type ImageApiItem } from './openai-image-client';
import { imageLogContext } from './image-log-context';
import type { LlmLogger } from '../logs/console';

interface ImageReceipt {
  path: string;
}

/** API 生图只提交一次；收到回执后独立恢复下载，沿用 Job/Result/AssetVersion 的版本追溯。 */
export class ImageApiJobRunner {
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
    private logs?: LlmLogger,
  ) {}

  recover(job: Job) {
    if (['created', 'succeeded', 'failed', 'interrupted'].includes(job.status)) return;
    const receipt = this.db.get<ImageReceipt>(
      'image_job_receipt',
      `image-job-receipt:${job.id}`,
    )?.data;
    let recoverable = false;
    try {
      const items = receipt ? JSON.parse(readFileSync(receipt.path, 'utf8')) : undefined;
      recoverable = Array.isArray(items) && items.length > 0;
    } catch {
      // 部分写入或已丢失的回执不能证明服务结果，禁止再次提交付费请求。
    }
    this.update(job, {
      status: recoverable ? 'failed' : 'unknown',
      resultRecoveryNeeded: recoverable,
      error: recoverable
        ? '图片下载中断，可重新下载已生成结果。'
        : '上次图片请求结果不明，请核对服务记录；系统不会自动重新提交。',
    });
  }

  retry(job: Job) {
    assert(
      !job.followUpStoppedAt,
      'JOB_FOLLOW_UP_STOPPED',
      '此任务已停止跟进，请在服务端核对历史结果。',
    );
    const receipt = this.db.get<ImageReceipt>(
      'image_job_receipt',
      `image-job-receipt:${job.id}`,
    )?.data;
    assert(
      job.snapshot.imageApi &&
        job.resultRecoveryNeeded &&
        ['failed', 'unknown'].includes(job.status) &&
        receipt &&
        existsSync(receipt.path),
      'NO_RECOVERY',
      '当前没有可重新下载的图片回执。',
    );
    return this.update(job, { status: 'downloading', error: undefined });
  }

  async process(job: Job) {
    if (this.disposed || !job.snapshot.imageApi) return;
    const target = job.snapshot.imageApi;
    const controller = new AbortController();
    this.controllers.add(controller);
    this.taskControllers.set(job.id, controller);
    let receipt = this.db.get<ImageReceipt>(
      'image_job_receipt',
      `image-job-receipt:${job.id}`,
    )?.data;
    let resultReceived = !!receipt;
    try {
      let items: ImageApiItem[];
      if (receipt) {
        items = JSON.parse(await readFile(receipt.path, 'utf8'));
        assert(
          Array.isArray(items) && items.length > 0,
          'NO_IMAGE',
          '图片回执已损坏，请核对服务结果。',
        );
      } else {
        // created 是唯一允许 POST 的状态；unknown/submitting 在没有回执时只能人工核对。
        if (job.status !== 'created') return;
        const provider = this.settings.resolveProvider(target.providerId);
        // 配置可能已被改作另一家服务，不能把当前凭据发送给排队时的旧地址。
        assert(
          provider.baseUrl === target.baseUrl,
          'IMAGE_PROVIDER_CHANGED',
          '图片提供商配置已改变，请重新创建任务。',
        );
        const references = job.snapshot.references.map((reference) => {
          const version = this.db.require<AssetVersion>('asset_version', reference.assetVersionId);
          const file = this.db.require<MediaFile>('file', version.fileId);
          return { path: this.assets.media.resolve(file.id), mime: file.mime };
        });
        for (const media of job.snapshot.tool?.media ?? []) {
          const file = this.db.require<MediaFile>('file', media.fileId);
          assert(
            media.kind === 'image' && file.mime.startsWith('image/'),
            'INVALID_MEDIA',
            '图片任务的参考素材类型不正确。',
          );
          references.push({ path: this.assets.media.resolve(file.id), mime: file.mime });
        }
        for (const { file } of new ReferenceImageService(this.db, this.assets.media).resolve(
          job.projectId,
          job.snapshot.referenceImageIds ?? [],
        )) {
          references.push({ path: this.assets.media.resolve(file.id), mime: file.mime });
        }
        job = this.update(job, { status: 'submitting', error: undefined });
        items = await new OpenAiImageClient(provider, this.logs).generate({
          model: target.model,
          prompt: job.snapshot.prompt,
          size: target.size,
          timeoutMs: target.timeoutMs,
          references,
          signal: controller.signal,
          logContext: imageLogContext(this.db, job),
        });
        resultReceived = true;
        if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
        await mkdir(this.assets.media.root, { recursive: true });
        const receiptPath = join(this.assets.media.root, job.id + '.job-image-response.json');
        // 先记录路径，再原子落盘；启动恢复只承认完整 JSON，避免把部分写入当成可恢复结果。
        this.db.put(
          'image_job_receipt',
          `image-job-receipt:${job.id}`,
          { path: receiptPath },
          undefined,
          job.id,
        );
        receipt = { path: receiptPath };
        await writeFile(receiptPath + '.part', JSON.stringify(items));
        await rename(receiptPath + '.part', receiptPath);
      }
      if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
      job = this.update(job, { status: 'downloading', resultRecoveryNeeded: true });
      const resultIds: string[] = [];
      for (const [index, item] of items.entries()) {
        const remoteOutput = `image-api:${index}`;
        const existing = this.db
          .list<GenerationResult>('result', job.id)
          .find((result) => result.remoteOutput === remoteOutput);
        if (existing) {
          // 已入库结果保持不可变；缺失媒体必须显式处理，不能用重下覆盖历史版本。
          this.assets.media.resolve(existing.fileId);
          resultIds.push(existing.id);
          continue;
        }
        const downloaded = await OpenAiImageClient.download(item, controller.signal);
        if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
        const filePath = join(this.assets.media.root, randomUUID() + downloaded.extension);
        const temporaryPath = filePath + '.part';
        try {
          await writeFile(temporaryPath, downloaded.bytes);
          const info = await probeMedia(temporaryPath);
          await rename(temporaryPath, filePath);
          if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
          const file = await this.assets.media.register(
            filePath,
            undefined,
            this.assets.media.owner(job),
          );
          if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
          this.db.transaction(() => {
            const result = this.db.put(
              'result',
              randomUUID(),
              {
                jobId: job.id,
                projectId: job.projectId,
                videoId: job.videoId,
                assetId: job.assetId,
                fileId: file.id,
                info,
                remoteOutput,
              },
              0,
              job.id,
            ).data as GenerationResult;
            if (job.assetId) this.assets.addFileVersion(job.assetId, file.id, job.id);
            resultIds.push(result.id);
            job = this.update(job, { resultIds: [...resultIds] });
          });
        } finally {
          await unlink(temporaryPath).catch(() => {});
        }
      }
      if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
      this.update(job, {
        status: 'succeeded',
        resultIds,
        resultRecoveryNeeded: false,
        error: undefined,
      });
      if (receipt) await unlink(receipt.path).catch(() => {});
    } catch (error) {
      if (this.disposed || this.db.require<Job>('job', job.id).cancelRequested) return;
      const recoverable = !!receipt && existsSync(receipt.path);
      const knownFailure =
        error instanceof StudioError || resultReceived || job.status === 'created';
      this.update(job, {
        status: knownFailure ? 'failed' : 'unknown',
        resultRecoveryNeeded: recoverable,
        error: recoverable
          ? '已收到图片结果，但保存未完成，可重新下载；不会重复生成。'
          : error instanceof StudioError
            ? error.message
            : '无法确认图片服务是否完成请求，请核对服务记录；系统不会自动重新提交。',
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
