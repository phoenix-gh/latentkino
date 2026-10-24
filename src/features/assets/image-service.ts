import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, rename, unlink } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  StudioError,
  type Asset,
  type Job,
  type GenerationResult,
  type Workflow,
  type Project,
  type Video,
} from '../../shared/domain';
import { assembleAssetImagePrompt } from '../../shared/asset-image-prompt';
import type { AssetService } from './service';
import type { SettingsService } from '../settings/service';
import type { GenerationService } from '../jobs/service';
import { buildHeaders } from '../settings/headers';
import { probeMedia } from '../media/process';
import type { ImageCreation, ImageCreationInput } from './image-types';

export class ImageCreationService {
  private controllers = new Set<AbortController>();
  private disposed = false;
  constructor(
    private db: StudioDb,
    private assets: AssetService,
    private settings: SettingsService,
    private jobs: GenerationService,
    private notify: (event: unknown) => void,
  ) {
    for (const record of db.list<ImageCreation>('image_creation'))
      if (record.source === 'openai' && ['running', 'downloading'].includes(record.status)) {
        const receipt = db.get<{ path: string }>('image_receipt', 'receipt:' + record.id)?.data;
        let recoverable = false;
        try {
          const items = receipt ? JSON.parse(readFileSync(receipt.path, 'utf8')) : undefined;
          recoverable = Array.isArray(items) && items.length > 0;
        } catch {
          /* A partial receipt cannot be recovered. */
        }
        this.update(record.id, {
          status: recoverable ? 'failed' : 'unknown',
          recoveryAvailable: recoverable,
          error: recoverable
            ? '下载中断，可以重新下载图片。'
            : '应用已退出，无法确认上次请求结果。请核对服务记录后再决定是否重新生成。',
        });
      }
  }
  private update(id: string, patch: Partial<ImageCreation>) {
    const current = this.db.require<ImageCreation>('image_creation', id);
    const saved = this.db.put(
      'image_creation',
      id,
      { ...current, ...patch },
      current.revision,
      current.projectId,
    ).data as ImageCreation;
    this.notify({ type: 'image.updated', entityId: id });
    return saved;
  }
  list(projectId: string) {
    this.db.require('project', projectId);
    return this.db.list<ImageCreation>('image_creation', projectId).map((record) => {
      if (!record.jobId) return record;
      const job = this.db.require<Job>('job', record.jobId);
      return {
        ...record,
        status: job.status,
        error: job.error,
        fileIds: this.db.list<GenerationResult>('result', job.id).map((r) => r.fileId),
      };
    });
  }
  create(input: ImageCreationInput) {
    const project = this.db.require<Project>('project', input.projectId);
    assert(input.prompt.trim() && input.name.trim(), 'EMPTY_PROMPT', '请填写素材名称和画面描述。');
    assert(['character', 'scene', 'prop'].includes(input.assetType), 'INVALID_TYPE');
    assert(
      ['1024x1024', '1536x1024', '1024x1536', '1536x864', '864x1536', 'auto'].includes(input.size),
      'INVALID_SIZE',
    );
    assert(['workflow', 'openai'].includes(input.source), 'INVALID_SOURCE');
    const asset = input.assetId ? this.db.require<Asset>('asset', input.assetId) : undefined;
    if (asset) {
      assert(asset.projectId === input.projectId, 'PROJECT_MISMATCH');
      assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
      assert(
        asset.type === input.assetType,
        'INVALID_TYPE',
        '素材类型已改变，请重新打开图片创作。',
      );
    }
    const video = asset?.videoId ? this.db.require<Video>('video', asset.videoId) : undefined;
    assert(!video || video.projectId === project.id, 'PROJECT_MISMATCH');
    const finalPrompt = assembleAssetImagePrompt({
      type: input.assetType,
      prompt: input.prompt,
      project,
      video,
    });
    let jobId: string | undefined;
    if (input.source === 'workflow') {
      assert(input.workflowId, 'WORKFLOW_NOT_CONFIGURED', '请选择图片工作流。');
      const workflow = this.db.require<Workflow>('workflow', input.workflowId);
      assert(workflow.outputType === 'image', 'INVALID_WORKFLOW');
      const [width, height] = (input.size === 'auto' ? '1024x1024' : input.size)
        .split('x')
        .map(Number);
      jobId = this.jobs.trial({
        projectId: input.projectId,
        workflowId: workflow.id,
        parameters: {
          prompt: finalPrompt,
          width,
          height,
          aspectRatio:
            input.size === '1536x864'
              ? '16:9'
              : input.size === '864x1536'
                ? '9:16'
                : width === height
                  ? '1:1'
                  : width > height
                    ? '3:2'
                    : '2:3',
        },
      }).id;
    } else {
      assert(
        input.providerId && input.model?.trim(),
        'MODEL_NOT_CONFIGURED',
        '请选择服务并填写图片模型。',
      );
      this.settings.resolveProvider(input.providerId);
    }
    const record = this.db.put(
      'image_creation',
      randomUUID(),
      {
        ...input,
        finalPrompt,
        jobId,
        status: input.source === 'openai' ? 'running' : 'created',
        fileIds: [],
        saved: {},
      },
      0,
      input.projectId,
    ).data as ImageCreation;
    if (input.source === 'openai') void this.generate(record);
    return record;
  }
  private async generate(record: ImageCreation) {
    const controller = new AbortController();
    this.controllers.add(controller);
    let received = false;
    try {
      const provider = this.settings.resolveProvider(record.providerId!);
      const response = await fetch(provider.baseUrl + '/images/generations', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]),
        headers: buildHeaders(
          {
            'Content-Type': 'application/json',
            ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
          },
          provider.headers,
        ),
        body: JSON.stringify({
          model: record.model,
          prompt: record.finalPrompt ?? record.prompt,
          n: 1,
          ...(record.size === 'auto' ? {} : { size: record.size }),
        }),
      });
      if (!response.ok)
        throw new StudioError(
          'IMAGE_REJECTED',
          `图片服务返回 HTTP ${response.status}，请检查模型、权限和生成参数。`,
        );
      const body = await response.json();
      received = true;
      assert(Array.isArray(body.data) && body.data.length, 'NO_IMAGE', '服务没有返回图片。');
      await mkdir(this.assets.media.root, { recursive: true });
      const receiptPath = join(this.assets.media.root, record.id + '.image-response.json');
      if (this.disposed) return;
      this.db.put(
        'image_receipt',
        'receipt:' + record.id,
        { path: receiptPath },
        undefined,
        record.id,
      );
      await writeFile(receiptPath + '.part', JSON.stringify(body.data.slice(0, 4)));
      await rename(receiptPath + '.part', receiptPath);
      if (this.disposed) return;
      this.update(record.id, { status: 'downloading', recoveryAvailable: true });
      await this.download(record.id, controller);
    } catch (error) {
      if (!this.disposed)
        this.update(record.id, {
          status: error instanceof StudioError || received ? 'failed' : 'unknown',
          error:
            error instanceof StudioError
              ? error.message
              : received
                ? '结果保存失败，请检查媒体目录。'
                : '无法确认服务是否完成请求，请核对服务记录；不会自动重复提交。',
        });
    } finally {
      this.controllers.delete(controller);
    }
  }
  retryDownload(creationId: string) {
    const record = this.db.require<ImageCreation>('image_creation', creationId);
    assert(
      record.recoveryAvailable && record.status === 'failed',
      'NO_RECOVERY',
      '当前没有需要重新下载的图片。',
    );
    const saved = this.update(record.id, { status: 'downloading', error: undefined });
    const controller = new AbortController();
    this.controllers.add(controller);
    void this.download(record.id, controller)
      .catch((error) => {
        if (!this.disposed)
          this.update(record.id, {
            status: 'failed',
            error:
              error instanceof StudioError
                ? error.message
                : '下载未完成，请检查网络及媒体目录后重试。',
          });
      })
      .finally(() => this.controllers.delete(controller));
    return saved;
  }
  private async download(creationId: string, controller: AbortController) {
    const receipt = this.db.require<{ path: string }>('image_receipt', 'receipt:' + creationId),
      items = JSON.parse(await readFile(receipt.path, 'utf8'));
    if (this.disposed) return;
    const completed = this.db.require<ImageCreation>('image_creation', creationId).fileIds.length;
    for (const item of items.slice(completed)) {
      let bytes: Buffer;
      if (typeof item.b64_json === 'string') {
        assert(item.b64_json.length < 90_000_000, 'IMAGE_TOO_LARGE', '返回图片过大。');
        bytes = Buffer.from(item.b64_json, 'base64');
      } else {
        const url = new URL(item.url);
        assert(
          ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password,
          'INVALID_IMAGE_URL',
        );
        const response = await fetch(url, {
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
        });
        assert(response.ok, 'IMAGE_DOWNLOAD_FAILED', '图片下载失败，可以重新下载。');
        const parts: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body!) {
          size += chunk.length;
          assert(size < 64_000_000, 'IMAGE_TOO_LARGE');
          parts.push(chunk);
        }
        bytes = Buffer.concat(parts);
      }
      const extension = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? '.png'
        : bytes[0] === 255 && bytes[1] === 216
          ? '.jpg'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
            ? '.webp'
            : undefined;
      assert(extension, 'INVALID_IMAGE', '服务返回的文件不是支持的图片。');
      await mkdir(this.assets.media.root, { recursive: true });
      const path = join(this.assets.media.root, randomUUID() + extension);
      try {
        await writeFile(path, bytes);
        await probeMedia(path);
        if (this.disposed) return;
        const file = await this.assets.media.register(path);
        if (this.disposed) return;
        const current = this.db.require<ImageCreation>('image_creation', creationId);
        this.update(creationId, { fileIds: [...current.fileIds, file.id] });
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    }
    if (!this.disposed) {
      this.update(creationId, { status: 'succeeded', error: undefined, recoveryAvailable: false });
      await unlink(receipt.path).catch(() => {});
    }
  }

  save(input: { creationId: string; fileId: string }) {
    const current = this.db.require<ImageCreation>('image_creation', input.creationId),
      record = this.list(current.projectId).find((r) => r.id === current.id)!;
    assert(record.fileIds.includes(input.fileId), 'INVALID_RESULT');
    if (record.saved[input.fileId])
      return this.db.require('asset_version', record.saved[input.fileId]);
    return this.db.transaction(() => {
      const asset = record.assetId
        ? this.db.require<Asset>('asset', record.assetId)
        : this.assets.create({
            projectId: record.projectId,
            type: record.assetType,
            name: record.name,
            description: '',
            prompt: record.prompt,
          });
      assert(asset.projectId === record.projectId, 'PROJECT_MISMATCH');
      const version = this.assets.addFileVersion(asset.id, input.fileId, record.jobId);
      this.update(record.id, {
        assetId: asset.id,
        saved: { ...record.saved, [input.fileId]: version.id },
      });
      return version;
    });
  }
  async upload(input: { projectId: string; type: Asset['type']; paths?: string[] }) {
    this.db.require('project', input.projectId);
    assert(['character', 'scene', 'prop'].includes(input.type), 'INVALID_TYPE');
    assert(input.paths?.length, 'INVALID_PATH');
    const files: { file: import('../../shared/domain').MediaFile; name: string }[] = [];
    for (const path of input.paths) {
      assert(
        ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extname(path).toLowerCase()),
        'INVALID_MEDIA',
      );
      await probeMedia(path);
      files.push({
        file: await this.assets.media.importFile(path),
        name: basename(path, extname(path)),
      });
    }
    return this.db.transaction(() =>
      files.map(({ file, name }) => {
        const asset = this.assets.create({
          projectId: input.projectId,
          type: input.type,
          name,
          description: '',
        });
        return this.assets.addFileVersion(asset.id, file.id);
      }),
    );
  }
  dispose() {
    this.disposed = true;
    for (const controller of this.controllers) controller.abort();
  }
}
