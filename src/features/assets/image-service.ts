import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { ReferenceImageService } from './reference-image-service';
import { supportsModelCapability } from '../../shared/model-capabilities';
import { assetSummaryFields, isLibraryImageType } from '../../shared/asset-content';
import { assetEditableContent } from '../../shared/asset-editing';
import { AssetTemplateService } from '../prompts/asset-template-service';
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
  type ModelConfig,
} from '../../shared/domain';
import {
  imageApiBucketKey,
  imageModelSizes,
  imageModelTimeoutMs,
  resolveImageApiConcurrency,
  WORKFLOW_IMAGE_SIZES,
  imageSizeRatio,
  isValidImageSize,
} from '../../shared/image-generation';
import { ImageApiConcurrencyTracker } from '../jobs/image-api-concurrency';
import type { AssetService } from './service';
import type { SettingsService } from '../settings/service';
import type { GenerationService } from '../jobs/service';
import { OpenAiImageClient, type ImageApiItem } from '../jobs/openai-image-client';
import { imageLogContext } from '../jobs/image-log-context';
import type { LlmLogger } from '../logs/console';
import { probeMedia } from '../media/process';
import type { ImageCreation, ImageCreationInput } from './image-types';

export class ImageCreationService {
  private controllers = new Set<AbortController>();
  private taskControllers = new Map<string, AbortController>();
  /** 等待图片接口并发槽位的独立创作任务，按提交顺序补位。 */
  private pendingQueue: { id: string; bucketKey: string }[] = [];
  private imageApiConcurrency: ImageApiConcurrencyTracker;
  private unsubscribeConcurrency: () => void;
  cancel(creationId: string) {
    const record = this.db.require<ImageCreation>('image_creation', creationId);
    if (!isJobFollowUpActive(record)) return record;
    this.pendingQueue = this.pendingQueue.filter((item) => item.id !== creationId);
    const saved = this.update(creationId, {
      status: 'interrupted',
      followUpStoppedAt: new Date().toISOString(),
      error: '本地请求已取消；提供商可能仍在执行已接收的生成任务。',
    });
    this.taskControllers.get(creationId)?.abort();
    return saved;
  }
  private disposed = false;
  constructor(
    private db: StudioDb,
    private assets: AssetService,
    private settings: SettingsService,
    private jobs: GenerationService,
    private notify: (event: unknown) => void,
    private logs?: LlmLogger,
    imageApiConcurrency?: ImageApiConcurrencyTracker,
  ) {
    this.imageApiConcurrency = imageApiConcurrency ?? new ImageApiConcurrencyTracker();
    this.unsubscribeConcurrency = this.imageApiConcurrency.onRelease(() => this.drainQueue());
    for (const record of db.list<ImageCreation>('image_creation')) {
      if (record.followUpStoppedAt) continue;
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
  }
  private update(id: string, patch: Partial<ImageCreation>) {
    const current = this.db.require<ImageCreation>('image_creation', id);
    if (current.followUpStoppedAt) return current;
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
        followUpStoppedAt: job.followUpStoppedAt,
        fileIds: this.db.list<GenerationResult>('result', job.id).map((r) => r.fileId),
      };
    });
  }
  stopFollowUp(input: { creationId: string }): ImageCreation {
    const record = this.db.require<ImageCreation>('image_creation', input.creationId);
    assert(
      record.source === 'openai' &&
        !record.jobId &&
        (record.status === 'unknown' || !!record.followUpStoppedAt),
      'JOB_FOLLOW_UP_UNAVAILABLE',
      '只有待核实的独立 API 图片创作任务可以停止跟进，请刷新任务状态。',
    );
    if (record.followUpStoppedAt) return record;
    // 独立 API 无法确认远端取消，只记录停止本地跟进并保留原状态与结果证据。
    return this.update(record.id, { followUpStoppedAt: new Date().toISOString() });
  }
  create(input: ImageCreationInput) {
    const project = this.db.require<Project>('project', input.projectId);
    const referenceImages = new ReferenceImageService(this.db, this.assets.media).resolve(
      input.projectId,
      input.referenceImageIds ?? [],
    );
    assert(input.prompt.trim() && input.name.trim(), 'EMPTY_PROMPT', '请填写素材名称和画面描述。');
    assert(isLibraryImageType(input.assetType), 'INVALID_TYPE');
    assert(['workflow', 'openai'].includes(input.source), 'INVALID_SOURCE');
    assert(typeof input.size === 'string' && isValidImageSize(input.size), 'INVALID_SIZE');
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
    for (const field of ['brief', 'design', 'promptDesignRevision'] as const)
      assert(
        input[field] === undefined || typeof input[field] === 'string',
        'INVALID_ASSET_CONTENT',
        '简单描述、画面描述和提示词关联信息必须是文字。',
      );
    new AssetTemplateService(this.db).validateSelections(
      input.assetType,
      input.templateSelections,
      asset?.templateSelections,
    );
    // 独立创作没有正式素材也必须在提交时留下内容，之后输入或正式设定变化不能影响它。
    const contentSnapshot = structuredClone(
      assetEditableContent({
        name: input.name,
        type: input.assetType,
        ...assetSummaryFields(input.assetType, input.brief ?? ''),
        design: input.design,
        referenceImages: referenceImages.map(({ image }) => image),
        prompt: input.prompt,
        templateSelections: input.templateSelections,
        promptDesignRevision: input.promptDesignRevision,
      }),
    );
    const video = asset?.videoId ? this.db.require<Video>('video', asset.videoId) : undefined;
    assert(!video || video.projectId === project.id, 'PROJECT_MISMATCH');
    const finalPrompt = input.prompt;
    let jobId: string | undefined;
    let imageModel: ModelConfig | undefined;
    if (input.source === 'workflow') {
      assert([...WORKFLOW_IMAGE_SIZES, 'auto'].includes(input.size), 'INVALID_SIZE');
      assert(input.workflowId, 'WORKFLOW_NOT_CONFIGURED', '请选择图片工作流。');
      const workflow = this.db.require<Workflow>('workflow', input.workflowId);
      assert(workflow.outputType === 'image', 'INVALID_WORKFLOW');
      const [width, height] = (input.size === 'auto' ? '1024x1024' : input.size)
        .split('x')
        .map(Number);
      const job = this.jobs.trial({
        projectId: input.projectId,
        workflowId: workflow.id,
        referenceImageIds: input.referenceImageIds,
        parameters: {
          prompt: finalPrompt,
          width,
          height,
          aspectRatio: imageSizeRatio(input.size === 'auto' ? '1024x1024' : input.size),
        },
      });
      // trial 不绑定素材身份；仍冻结同一份内容，让保存其输出时能从 Job 追溯。
      this.db.put(
        'job',
        job.id,
        { ...job, snapshot: { ...job.snapshot, assetContent: structuredClone(contentSnapshot) } },
        job.revision,
      );
      jobId = job.id;
    } else {
      assert(
        input.providerId && input.model?.trim(),
        'MODEL_NOT_CONFIGURED',
        '请选择服务并填写图片模型。',
      );
      const provider = this.settings.resolveProvider(input.providerId);
      if (input.modelId) {
        imageModel = provider.models.find((candidate) => candidate.id === input.modelId);
        assert(
          imageModel && supportsModelCapability(imageModel, 'image'),
          'IMAGE_MODEL_UNAVAILABLE',
          '图片模型已不可用，请重新选择。',
        );
        assert(
          !referenceImages.length || imageModel.imageOptions?.supportsReferences,
          'IMAGE_REFERENCES_UNSUPPORTED',
          '所选图片模型不支持参考图。',
        );
        assert(
          referenceImages.length <= (imageModel.imageOptions?.maxReferences ?? 1),
          'REFERENCE_LIMIT',
          '参考图数量超过所选图片模型的上限。',
        );
        assert(
          imageModelSizes(imageModel).includes(input.size),
          'INVALID_IMAGE_SIZE',
          '图片模型不支持所选尺寸。',
        );
      }
    }
    const id = randomUUID();
    const bucketKey =
      input.source === 'openai'
        ? imageApiBucketKey({
            providerId: input.providerId!,
            modelId: input.modelId,
            model: imageModel?.model ?? input.model,
          })
        : undefined;
    const acquired =
      bucketKey !== undefined &&
      this.imageApiConcurrency.tryAcquire(
        bucketKey,
        id,
        resolveImageApiConcurrency(this.settings.list().providers, {
          providerId: input.providerId!,
          modelId: input.modelId,
          model: imageModel?.model ?? input.model,
        }),
      );
    const record = this.db.put(
      'image_creation',
      id,
      {
        ...input,
        model: imageModel?.model ?? input.model,
        apiTimeoutMs: imageModel ? imageModelTimeoutMs(imageModel) : undefined,
        finalPrompt,
        templateSelections: contentSnapshot.templateSelections
          ? { ...contentSnapshot.templateSelections }
          : undefined,
        contentSnapshot,
        jobId,
        status: acquired ? 'running' : 'created',
        fileIds: [],
        saved: {},
      },
      0,
      input.projectId,
    ).data as ImageCreation;
    if (acquired) void this.generate(record);
    else if (bucketKey) this.pendingQueue.push({ id: record.id, bucketKey });
    return record;
  }
  /** 有槽位空出时按提交顺序补位排队中的独立图片创作任务。 */
  private drainQueue() {
    if (this.disposed || !this.pendingQueue.length) return;
    const providers = this.settings.list().providers;
    const remaining: { id: string; bucketKey: string }[] = [];
    for (const entry of this.pendingQueue) {
      const current = this.db.get<ImageCreation>('image_creation', entry.id)?.data;
      if (!current || current.status !== 'created' || current.followUpStoppedAt) continue;
      const limit = resolveImageApiConcurrency(providers, {
        providerId: current.providerId!,
        modelId: current.modelId,
        model: current.model,
      });
      if (this.imageApiConcurrency.tryAcquire(entry.bucketKey, current.id, limit)) {
        const started = this.update(current.id, { status: 'running' });
        void this.generate(started);
      } else {
        remaining.push(entry);
      }
    }
    this.pendingQueue = remaining;
  }
  private async generate(record: ImageCreation) {
    const controller = new AbortController();
    this.controllers.add(controller);
    this.taskControllers.set(record.id, controller);
    let received = false;
    try {
      const provider = this.settings.resolveProvider(record.providerId!);
      const client = new OpenAiImageClient(provider, this.logs);
      const items = await client.generate({
        model: record.model!,
        prompt: record.finalPrompt ?? record.prompt,
        size: record.size,
        timeoutMs: record.apiTimeoutMs,
        references: new ReferenceImageService(this.db, this.assets.media)
          .resolve(record.projectId, record.referenceImageIds ?? [])
          .map(({ file }) => ({ path: this.assets.media.resolve(file.id), mime: file.mime })),
        signal: controller.signal,
        logContext: imageLogContext(this.db, record),
      });
      received = true;
      await mkdir(this.assets.media.root, { recursive: true });
      const receiptPath = join(this.assets.media.root, record.id + '.image-response.json');
      if (this.disposed || controller.signal.aborted) return;
      this.db.put(
        'image_receipt',
        'receipt:' + record.id,
        { path: receiptPath },
        undefined,
        record.id,
      );
      await writeFile(receiptPath + '.part', JSON.stringify(items));
      await rename(receiptPath + '.part', receiptPath);
      if (this.disposed || controller.signal.aborted) return;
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
      this.taskControllers.delete(record.id);
      this.imageApiConcurrency.release(record.id);
    }
  }
  retryDownload(creationId: string) {
    const record = this.db.require<ImageCreation>('image_creation', creationId);
    assert(
      !record.followUpStoppedAt,
      'JOB_FOLLOW_UP_STOPPED',
      '此任务已停止跟进，请在服务端核对历史结果。',
    );
    assert(
      record.recoveryAvailable && record.status === 'failed',
      'NO_RECOVERY',
      '当前没有需要重新下载的图片。',
    );
    const saved = this.update(record.id, { status: 'downloading', error: undefined });
    const controller = new AbortController();
    this.controllers.add(controller);
    this.taskControllers.set(record.id, controller);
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
      .finally(() => {
        this.controllers.delete(controller);
        this.taskControllers.delete(record.id);
      });
    return saved;
  }
  private async download(creationId: string, controller: AbortController) {
    const receipt = this.db.require<{ path: string }>('image_receipt', 'receipt:' + creationId);
    const items = JSON.parse(await readFile(receipt.path, 'utf8')) as ImageApiItem[];
    if (this.disposed || controller.signal.aborted) return;
    const completed = this.db.require<ImageCreation>('image_creation', creationId).fileIds.length;
    for (const item of items.slice(completed)) {
      // 已付费结果的下载恢复不依赖提供商当前是否启用，也不需要读取其认证信息。
      const downloaded = await OpenAiImageClient.download(item, controller.signal);
      await mkdir(this.assets.media.root, { recursive: true });
      const path = join(this.assets.media.root, randomUUID() + downloaded.extension);
      try {
        await writeFile(path, downloaded.bytes);
        await probeMedia(path);
        if (this.disposed || controller.signal.aborted) return;
        const file = await this.assets.media.register(
          path,
          undefined,
          this.assets.media.owner(this.db.require<ImageCreation>('image_creation', creationId)),
        );
        if (this.disposed || controller.signal.aborted) return;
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
      const content = record.contentSnapshot
        ? assetEditableContent(record.contentSnapshot)
        : {
            name: record.name,
            type: record.assetType,
            ...assetSummaryFields(record.assetType, record.brief ?? ''),
            design: record.design,
            prompt: record.prompt,
            templateSelections: record.templateSelections,
            promptDesignRevision: record.promptDesignRevision,
          };
      const asset = record.assetId
        ? this.db.require<Asset>('asset', record.assetId)
        : this.assets.create({
            projectId: record.projectId,
            ...content,
          });
      assert(asset.projectId === record.projectId, 'PROJECT_MISMATCH');
      assert(asset.type === record.assetType, 'INVALID_TYPE', '素材类型已改变，请重新核对图片。');
      const version = this.assets.addFileVersion(
        asset.id,
        input.fileId,
        record.jobId,
        record.contentSnapshot ?? null,
      );
      this.update(record.id, {
        assetId: asset.id,
        saved: { ...record.saved, [input.fileId]: version.id },
      });
      return version;
    });
  }
  async uploadReferences(input: { projectId: string; paths?: string[] }) {
    return new ReferenceImageService(this.db, this.assets.media).upload(input);
  }
  async upload(input: { projectId: string; type: Asset['type']; paths?: string[] }) {
    this.db.require('project', input.projectId);
    assert(isLibraryImageType(input.type), 'INVALID_TYPE');
    assert(input.paths?.length, 'INVALID_PATH');
    const files: { file: import('../../shared/domain').MediaFile; name: string }[] = [];
    for (const path of input.paths) {
      assert(
        ['.png', '.apng', '.jpg', '.jpeg', '.webp', '.gif'].includes(extname(path).toLowerCase()),
        'INVALID_MEDIA',
      );
      await probeMedia(path);
      files.push({
        file: await this.assets.media.importFile(path, {
          projectId: input.projectId,
          assetType: input.type,
        }),
        name: basename(path, extname(path)),
      });
    }
    return this.db.transaction(() =>
      files.map(({ file, name }) => {
        const asset = this.assets.create({
          projectId: input.projectId,
          type: input.type,
          name,
          ...assetSummaryFields(input.type, ''),
        });
        return this.assets.addFileVersion(asset.id, file.id);
      }),
    );
  }
  dispose() {
    this.disposed = true;
    this.pendingQueue = [];
    this.unsubscribeConcurrency();
    for (const controller of this.controllers) controller.abort();
  }
}
