/** 独立 H3 工具：只保存输入和生成快照，远端执行、恢复与取消统一交给任务服务。 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { unlink } from 'node:fs/promises';
import { toolMediaKind } from './media-formats';
import { z } from 'zod';
import {
  IMAGE_TOOL_RATIOS,
  IMAGE_TOOL_RESOLUTIONS,
  imageToolSpec,
  imageToolApiSize,
  type ImageToolResolution,
} from './image-options';
import type { ImageGenerationTarget } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import type { Favorite } from '../favorites/types';
import { toolMediaOwner } from '../../storage/media-layout';
import {
  assert,
  StudioError,
  type GenerationResult,
  type GenerationSnapshot,
  type Job,
  type MediaFile,
  type ModelConfig,
  type Provider,
  type Workflow,
} from '../../shared/domain';
import { H3_FORMATS } from '../prompts/h3-catalog';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import {
  resolveApiImageSize,
  imageModelTimeoutMs,
  imageSizeRatio,
} from '../../shared/image-generation';
import type { SettingsService } from '../settings/service';
import type { GenerationService } from '../jobs/service';
import type { LlmClient } from '../authoring/llm-client';
import { parseGeneratedPrompts } from '../authoring/parse-prompts';
import { buildRewriteRequest } from '../prompts/adapter-runtime';
import { operationVariableKeys, ADAPTER_REWRITE_OPERATION_KEY } from '../prompts/operations';
import { compileWorkflow, exposedParamKey } from '../workflows/compiler';
import { probeMedia } from '../media/process';
import { toolPrompt, toolReferences, toolDescription } from './references';
import { beatsIssue } from '../storyboard/shot-beats';
import { h3ToolInputSchema as inputSchema } from './schema';
import { acceptsReferenceSlot } from '../workflows/binding-rules';
import { boardTargetKey } from './storyboard-state';
import { toolGenerationInput } from './shot-selection';
import { removeToolHistory } from './history-removal';
import {
  activeToolMedia,
  resolveH3Workflow,
  toolMediaParameters,
  toolVideoSpec,
  validateH3Input,
  validateToolWorkflow,
} from './rules';
import {
  DEFAULT_H3_INPUT,
  H3_TOOL_SCOPE,
  type H3ToolInput,
  type ToolMedia,
  type ToolHistoryItem,
} from './types';

const mediaImportSchema = z.object({
  recordId: z.string().uuid().optional(),
  toolKind: z.enum(['h3-video', 'h3-image']).optional(),
});
const toolMediaImport = z.union([
  mediaImportSchema.extend({
    paths: z.array(z.string().min(1)).min(1).max(9),
    kind: z.enum(['image', 'video', 'audio']),
  }),
  mediaImportSchema.extend({
    clipboardFiles: z
      .array(
        z.union([
          z.object({ path: z.string().min(1) }),
          z.object({ name: z.string().min(1), bytes: z.instanceof(Uint8Array) }),
        ]),
      )
      .min(1)
      .max(30),
  }),
]);

export class H3ToolService {
  private readonly preparingVideos = new Map<string, AbortController>();
  private readonly inFlightRewrites = new Map<
    string,
    {
      requestId: string;
      result: Promise<string>;
      waiters: number;
    }
  >();

  constructor(
    private db: StudioDb,
    private media: MediaStore,
    private settings: SettingsService,
    private jobs: GenerationService,
    private llm: LlmClient,
    private notify: (event: unknown) => void,
  ) {}

  async remove(input: { jobId: string }) {
    const parsed = z.object({ jobId: z.string().uuid() }).parse(input);
    const removed = await removeToolHistory(this.db, parsed);
    this.notify({ type: 'job.updated', payload: { jobId: parsed.jobId, removed: true } });
    return removed;
  }

  list(
    input: {
      offset?: number;
      limit?: number;
      kind?: 'h3-video' | 'h3-image' | 'h3-board' | 'speech' | 'music';
      sessionId?: string;
      targetKey?: string;
      successfulOnly?: boolean;
      selectedId?: string;
      /** 只列出该制作记录的任务；快照中的记录身份沿用 input.archiveId 字段。 */
      recordId?: string;
    } = {},
  ): {
    items: ToolHistoryItem[];
    total: number;
    selected?: ToolHistoryItem;
  } {
    const recordId = z.string().uuid().optional().parse(input.recordId);
    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 20)));
    const rows = this.db
      .list<Job>('job')
      .filter((job) => job.snapshot.tool?.kind === (input.kind ?? 'h3-video'))
      .filter((job) => !recordId || job.snapshot.tool?.input.archiveId === recordId)
      // 独立图片工具只显示不属于任何制作记录的图片，制作中的图片留在对应记录里。
      .filter((job) =>
        recordId || input.kind !== 'h3-image' ? true : !job.snapshot.tool?.input.archiveId,
      )
      .filter((job) => !input.sessionId || job.snapshot.tool?.board?.sessionId === input.sessionId)
      .filter(
        (job) =>
          !input.targetKey ||
          (job.snapshot.tool?.board &&
            boardTargetKey(job.snapshot.tool.board.target) === input.targetKey),
      )
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id),
      );
    const visible = input.successfulOnly ? rows.filter((job) => job.status === 'succeeded') : rows;
    const selected = rows.find((job) => job.id === input.selectedId);
    return {
      total: visible.length,
      selected: selected
        ? { ...selected, results: this.db.list<GenerationResult>('result', selected.id) }
        : undefined,
      items: visible
        .slice(offset, offset + limit)
        .map((job) => ({ ...job, results: this.db.list<GenerationResult>('result', job.id) })),
    };
  }

  async importMedia(input: z.input<typeof toolMediaImport>): Promise<ToolMedia[]> {
    const parsed = toolMediaImport.parse(input);
    const sources =
      'paths' in parsed ? parsed.paths.map((path) => ({ path })) : parsed.clipboardFiles;
    const selected: ToolMedia[] = [];
    // 同一批导入共用一个归属；没有制作记录的独立工具以本次导入作为生成身份。
    const owner = {
      ...toolMediaOwner(parsed.toolKind ?? 'h3-video', randomUUID(), parsed.recordId),
      category: '输入素材',
    };
    const importedIds: string[] = [];
    try {
      for (const source of sources) {
        const name = basename('path' in source ? source.path : source.name);
        const kind = 'kind' in parsed ? parsed.kind : toolMediaKind(name);
        assert(
          parsed.toolKind !== 'h3-image' || kind === 'image',
          'INVALID_MEDIA',
          '图片生成只接受参考图片。',
        );
        const file =
          'path' in source
            ? await this.media.importFile(source.path, owner)
            : await this.media.writeBuffer(
                Buffer.from(source.bytes),
                extname(name).toLowerCase(),
                owner,
              );
        importedIds.push(file.id);
        assert(
          file.mime.startsWith(`${kind}/`),
          'INVALID_MEDIA',
          '选择的文件类型与素材用途不一致。',
        );
        if (kind !== 'audio') await probeMedia(this.media.resolve(file.id));
        selected.push({ fileId: file.id, name, kind });
      }
    } catch (error) {
      // 草稿只接收整批结果。后续文件损坏时一并清理本批已生成的媒体副本。
      for (const id of importedIds) {
        await unlink(this.media.resolve(id));
        this.db.remove('file', id);
      }
      throw error;
    }
    return selected;
  }

  async importFavorites(input: {
    favoriteIds: string[];
    toolKind?: 'h3-video' | 'h3-image';
    imagesOnly?: boolean;
    recordId?: string;
  }): Promise<ToolMedia[]> {
    const parsed = z
      .object({
        toolKind: z.enum(['h3-video', 'h3-image']).optional(),
        favoriteIds: z.array(z.string().uuid()).min(1).max(9),
        imagesOnly: z.boolean().optional(),
        recordId: z.string().uuid().optional(),
      })
      .parse(input);
    const favorites = [...new Set(parsed.favoriteIds)].map((favoriteId) => {
      const favorite = this.db.require<Favorite>('favorite', favoriteId);
      assert(
        !parsed.imagesOnly || favorite.kind === 'image',
        'INVALID_MEDIA',
        '此处只能选择收藏的图片。',
      );
      const file = this.db.require<MediaFile>('file', favorite.fileId);
      assert(file.mime.startsWith(`${favorite.kind}/`), 'INVALID_MEDIA', '收藏的文件类型不匹配。');
      return favorite;
    });
    const selected: ToolMedia[] = [];
    // 当前制作持有独立副本，移除收藏或清理制作时不会影响另一方。
    for (const favorite of favorites) {
      const [media] = await this.importMedia({
        paths: [this.media.resolve(favorite.fileId)],
        kind: favorite.kind,
        recordId: parsed.recordId,
        toolKind: parsed.toolKind ?? 'h3-video',
      });
      selected.push({ ...media, name: favorite.name });
    }
    return selected;
  }

  async importHistoryImage(input: { resultId: string }): Promise<ToolMedia> {
    const result = this.db.require<GenerationResult>(
      'result',
      z.string().uuid().parse(input.resultId),
    );
    const job = this.db.require<Job>('job', result.jobId);
    assert(job.snapshot.tool?.kind === 'h3-image', 'INVALID_MEDIA', '请选择图片生成历史中的图片。');
    // 草稿使用独立副本，删除原始历史后仍可继续生成。
    const [image] = await this.importMedia({
      paths: [this.media.resolve(result.fileId)],
      kind: 'image',
      toolKind: 'h3-image',
    });
    return { ...image, name: '历史生成图片' };
  }

  async create(rawInput: H3ToolInput & { requestId?: string }): Promise<Job> {
    const jobId = z.string().uuid().optional().parse(rawInput.requestId) ?? randomUUID();
    assert(
      !this.preparingVideos.has(jobId) && !this.db.get('job', jobId),
      'DUPLICATE_REQUEST',
      '这次视频提交已存在。',
    );
    const input = inputSchema.parse(rawInput);
    validateH3Input(input);
    const generated = toolGenerationInput(input);
    const media = structuredClone(activeToolMedia(input));
    this.assertFiles(media);
    const workflow = resolveH3Workflow(this.settings.list(), input.mode);
    assert(
      workflow,
      'H3_NOT_CONFIGURED',
      '当前模式尚无可用的 H3 配置，请先在 ComfyUI 中导入并启用对应模式的 H3 工作流。',
    );
    validateToolWorkflow(generated, workflow);
    const prompt = toolPrompt(input);
    const snapshot: GenerationSnapshot = {
      tool: { kind: 'h3-video', input: structuredClone(input), media },
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId, input.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId, input.serviceId),
      mode: input.mode,
      videoSpec: toolVideoSpec(generated, workflow),
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh', syncState: 'synced' },
      description: 'H3 视频生成',
      references: [],
      plannedSeconds: generated.seconds,
      seed: input.seed === -1 ? randomInt(0, 2147483647) : input.seed,
    };
    // 先编译占位文件名，所有输入和绑定错误都在调用改写模型之前发现。
    compileWorkflow(
      workflow,
      this.parameters(
        snapshot,
        media.map((item) => item.name),
      ),
    );
    if (input.autoRewrite) {
      const controller = new AbortController();
      this.preparingVideos.set(jobId, controller);
      try {
        snapshot.prompt = await this.rewrite(input, workflow, media, controller.signal);
        controller.signal.throwIfAborted();
      } finally {
        this.preparingVideos.delete(jobId);
      }
      snapshot.prompts = { zh: '', en: snapshot.prompt, submitLanguage: 'en', syncState: 'synced' };
    }
    return this.enqueue(snapshot, jobId);
  }

  /** 同一编号贯穿提示词整理和入队，取消跨过入队边界时仍只作用于这次提交。 */
  async cancelSubmission(input: { requestId: string }) {
    const jobId = z.string().uuid().parse(input.requestId);
    const preparing = this.preparingVideos.get(jobId);
    if (preparing) {
      preparing.abort(new StudioError('H3_SUBMISSION_CANCELLED', '已取消视频提交。'));
      return { message: '已取消视频提交。' };
    }
    const job = this.db.get<Job>('job', jobId)?.data;
    assert(job?.snapshot.tool?.kind === 'h3-video', 'JOB_NOT_FOUND', '没有找到这次视频提交。');
    const result = await this.jobs.cancel({ jobId });
    return {
      message: result.cancelRequested ? (result.error ?? '已取消视频任务。') : '视频任务已结束。',
    };
  }

  async generateImage(input: {
    /** 从制作记录内生成时传入，结果归入该记录的历史与媒体目录。 */
    recordId?: string;
    prompt: string;
    mode?: 'text' | 'reference';
    references?: ToolMedia[];
    aspectRatio?: string;
    resolution?: ImageToolResolution;
    target?: ImageGenerationTarget;
  }): Promise<Job> {
    const prompt = z.string().trim().min(1, '请填写图片提示词。').max(100_000).parse(input.prompt);
    const mode = z
      .enum(['text', 'reference'])
      .parse(input.mode ?? (input.references?.length ? 'reference' : 'text'));
    const aspectRatio = z.enum(IMAGE_TOOL_RATIOS).parse(input.aspectRatio ?? '1:1');
    const resolution = z.enum(IMAGE_TOOL_RESOLUTIONS).parse(input.resolution ?? '1K');
    const references =
      mode === 'reference' ? inputSchema.shape.references.parse(input.references ?? []) : [];
    assert(
      mode !== 'reference' || references.length > 0,
      'MISSING_REFERENCE',
      '请至少选择一张参考图片。',
    );
    return this.queueToolImage({
      prompt,
      media: references,
      spec: imageToolSpec(aspectRatio, resolution),
      imageOptions: { aspectRatio, resolution, target: input.target },
      toolInput: {
        ...DEFAULT_H3_INPUT,
        archiveId: z.string().uuid().optional().parse(input.recordId),
        prompt,
        mode: mode === 'reference' ? 'Reference' : 'T2VA',
        references,
      },
    });
  }

  generateSpeech(raw: { text: string; workflowId?: string }): Job {
    const input = z
      .object({
        text: z.string().trim().min(1, '请填写配音文本。').max(100_000),
        workflowId: z.string().uuid().optional(),
      })
      .parse(raw);
    const workflowId = input.workflowId ?? this.settings.list().speechWorkflowId;
    assert(workflowId, 'WORKFLOW_NOT_CONFIGURED', '请先在设置中添加并选择语音工作流。');
    const workflow = this.db.require<Workflow>('workflow', workflowId);
    assert(
      workflow.enabled && workflow.outputType === 'audio',
      'INVALID_WORKFLOW',
      '请选择已启用的语音工作流。',
    );
    assert(
      workflow.mappings.some((mapping) => mapping.source === 'prompt'),
      'MISSING_BINDING',
      '语音工作流必须将配音文本绑定到 prompt 参数。',
    );
    const snapshot: GenerationSnapshot = {
      tool: { kind: 'speech', input: { ...DEFAULT_H3_INPUT, prompt: input.text }, media: [] },
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId),
      prompt: input.text,
      prompts: { zh: input.text, en: '', submitLanguage: 'zh', syncState: 'synced' },
      description: '语音生成',
      references: [],
      plannedSeconds: 0,
      videoSpec: { width: 0, height: 0, aspectRatio: '1:1', fps: 24, targetSeconds: 0 },
      seed: randomInt(0, 2147483647),
    };
    compileWorkflow(workflow, this.parameters(snapshot, []));
    return this.enqueue(snapshot);
  }

  generateMusic(raw: {
    prompt: string;
    title?: string;
    lyrics?: string;
    negativePrompt?: string;
    durationSeconds?: number;
    seed?: number;
    workflowId?: string;
    extraParams?: Record<string, string | number | boolean>;
  }): Job {
    const input = z
      .object({
        prompt: z.string().trim().min(1, '请填写音乐风格或画面氛围描述。').max(4000),
        title: z.string().trim().max(100).optional(),
        lyrics: z.string().max(20_000).optional(),
        negativePrompt: z.string().max(4000).optional(),
        durationSeconds: z.number().min(5).max(300).optional(),
        seed: z.number().int().min(-1).max(2147483647).optional(),
        workflowId: z.string().uuid().optional(),
        extraParams: z
          .record(
            z.string().min(1),
            z.union([z.string().max(4000), z.number().finite(), z.boolean()]),
          )
          .optional(),
      })
      .parse(raw);
    const workflowId = input.workflowId;
    assert(workflowId, 'WORKFLOW_NOT_CONFIGURED', '请先选择 ComfyUI 音频工作流。');
    const workflow = this.db.require<Workflow>('workflow', workflowId);
    assert(
      workflow.enabled && workflow.outputType === 'audio',
      'INVALID_WORKFLOW',
      '请选择已启用的 ComfyUI 音频工作流。',
    );
    assert(
      workflow.mappings.some((mapping) => mapping.source === 'prompt'),
      'MISSING_BINDING',
      '音乐工作流必须将提示词绑定到 prompt 参数。',
    );
    const durationSeconds = input.durationSeconds ?? 30;
    const seedInput = input.seed ?? -1;
    const resolvedSeed = seedInput === -1 ? randomInt(0, 2147483647) : seedInput;
    const lyrics = input.lyrics?.trim() ?? '';
    const negativePrompt = input.negativePrompt?.trim() ?? '';
    const snapshot: GenerationSnapshot = {
      tool: {
        kind: 'music',
        ...(input.title ? { title: input.title } : {}),
        input: {
          ...DEFAULT_H3_INPUT,
          prompt: input.prompt,
          seconds: durationSeconds,
          seed: seedInput,
        },
        media: [],
        musicOptions: {
          ...(lyrics ? { lyrics } : {}),
          ...(negativePrompt ? { negativePrompt } : {}),
        },
        ...(input.extraParams && Object.keys(input.extraParams).length
          ? { extraParams: input.extraParams }
          : {}),
      },
      workflow: structuredClone(workflow),
      serviceId: this.settings.generationServiceId(workflow.serviceId),
      execution: this.settings.generationTarget(workflow.serviceId),
      prompt: input.prompt,
      prompts: { zh: '', en: input.prompt, submitLanguage: 'en', syncState: 'synced' },
      description: '音乐制作',
      references: [],
      plannedSeconds: durationSeconds,
      videoSpec: {
        width: 0,
        height: 0,
        aspectRatio: '1:1',
        fps: 24,
        targetSeconds: durationSeconds,
      },
      seed: resolvedSeed,
    };
    compileWorkflow(workflow, this.parameters(snapshot, []));
    return this.enqueue(snapshot);
  }

  rename(raw: { jobId: string; title: string }): Job {
    const input = z
      .object({
        jobId: z.string().uuid(),
        title: z.string().trim().max(100),
      })
      .parse(raw);
    const job = this.db.require<Job>('job', input.jobId);
    assert(job.snapshot.tool, 'INVALID_JOB', '只能重命名工具箱生成的记录。');
    const { title: _previousTitle, ...restTool } = job.snapshot.tool;
    const nextTool = input.title ? { ...restTool, title: input.title } : restTool;
    const updated = this.db.put(
      'job',
      job.id,
      {
        ...job,
        snapshot: {
          ...job.snapshot,
          tool: nextTool,
        },
      },
      job.revision,
    ).data;
    this.notify({ type: 'job.updated', payload: { jobId: job.id } });
    return updated;
  }

  queueToolImage(input: {
    prompt: string;
    media?: ToolMedia[];
    toolInput?: H3ToolInput;
    board?: import('./types').ToolSnapshot['board'];
    spec?: { width: number; height: number; aspectRatio: string };
    imageOptions?: import('./types').ToolSnapshot['imageOptions'];
  }): Job {
    const prompt = input.prompt;
    const media = structuredClone(input.media ?? []);
    this.assertFiles(media);
    assert(
      media.every((item) => item.kind === 'image'),
      'INVALID_MEDIA',
      '分镜图只接受图片参考。',
    );
    const target = this.settings.resolveImageGeneration({}, input.imageOptions?.target);
    const snapshot: GenerationSnapshot = {
      tool: {
        kind: input.board ? 'h3-board' : 'h3-image',
        input: structuredClone(input.toolInput ?? { ...DEFAULT_H3_INPUT, prompt }),
        media,
        board: input.board,
        imageOptions: structuredClone(input.imageOptions),
      },
      prompt,
      prompts: { zh: prompt, en: '', submitLanguage: 'zh', syncState: 'synced' },
      description: input.board ? 'H3 工具 · 分镜图' : 'H3 工具 · 图片素材',
      references: [],
      plannedSeconds: 5,
      videoSpec: {
        width: 1024,
        height: 1024,
        aspectRatio: '1:1',
        ...input.spec,
        fps: 24,
        targetSeconds: 5,
      },
      seed: randomInt(0, 2147483647),
    };
    if (target.source === 'workflow') {
      assert(
        media.length <= target.workflow.maxReferences,
        'REFERENCE_LIMIT',
        '图片生成配置支持的参考图数量不足。',
      );
      for (const index of media.keys())
        assert(
          acceptsReferenceSlot(target.workflow, index, media.length),
          'MISSING_BINDING',
          `图片生成配置未绑定第 ${index + 1} 张参考图。`,
        );
      snapshot.workflow = structuredClone(target.workflow);
      snapshot.serviceId = this.settings.generationServiceId(target.workflow.serviceId);
      snapshot.execution = this.settings.generationTarget(target.workflow.serviceId);
      compileWorkflow(
        target.workflow,
        this.parameters(
          snapshot,
          media.map((item) => item.name),
        ),
      );
    } else {
      assert(
        !media.length ||
          (target.model.imageOptions?.supportsReferences &&
            media.length <= (target.model.imageOptions.maxReferences ?? 1)),
        'REFERENCE_LIMIT',
        '默认图片模型不支持当前参考图数量，请调整图片生成配置。',
      );
      const size = input.imageOptions
        ? imageToolApiSize(target.model, snapshot.videoSpec)
        : resolveApiImageSize(target.model, snapshot.videoSpec, target.size);
      // 快照记实际请求尺寸，期望的比例和档位仍保存在 tool.imageOptions 中。
      if (input.imageOptions && size !== 'auto') {
        const [width, height] = size.split('x').map(Number);
        snapshot.videoSpec = {
          ...snapshot.videoSpec,
          width,
          height,
          aspectRatio: imageSizeRatio(size),
        };
      }
      snapshot.imageApi = {
        providerId: target.provider.id,
        providerName: target.provider.name,
        baseUrl: target.provider.baseUrl,
        modelId: target.model.id,
        model: target.model.model,
        modelName: target.model.name,
        size,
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
    return this.enqueue(snapshot);
  }

  async rewriteShots(rawInput: H3ToolInput) {
    const input = inputSchema.parse(rawInput);
    assert(input.prompt.trim(), 'EMPTY_PROMPT', '请先填写本段简述。');
    assert(
      input.seconds >= 1 && input.seconds <= 15,
      'INVALID_DURATION',
      '请先设置 1～15 秒的生成时长。',
    );
    this.assertFiles(activeToolMedia(input));
    const { provider, model } = this.settings.resolveModel();
    const raw = await this.llm.generate(
      provider,
      model,
      [
        {
          role: 'system',
          content:
            '根据用户简述写视频镜头。只输出 JSON：{"shots":[{"start":0,"end":4,"text":"画面、动作、运镜、表演和声音"}]}。使用中文描述，保留对白原文。所有镜头从 0 秒起首尾相接，最后准确结束于给定总时长。只使用给定素材标签，不虚构素材，不把全部素材强制塞进镜头。不添加说明或 Markdown。',
        },
        {
          role: 'user',
          content: JSON.stringify({
            seconds: input.seconds,
            description: toolPrompt({ ...input, shots: undefined }),
            references: toolReferences(input).map(({ label, tag }) => ({ name: label, tag })),
          }),
        },
      ],
      { stage: 'H3 工具 · 按简述重写镜头' },
    );
    let decoded: unknown;
    try {
      decoded = JSON.parse(
        raw
          .trim()
          .replace(/^```(?:json)?\s*\n?/, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      assert(false, 'INVALID_SHOTS', '模型未返回有效镜头列表，原有内容已保留。');
    }
    const parsed = z
      .object({
        shots: z
          .array(
            z.object({
              start: z.number().nonnegative(),
              end: z.number().positive(),
              text: z.string().trim().min(1).max(10_000),
            }),
          )
          .min(1)
          .max(20),
      })
      .safeParse(decoded);
    assert(parsed.success, 'INVALID_SHOTS', '模型返回的镜头格式不完整，原有内容已保留。');
    const shots = parsed.data.shots.map((shot) => ({
      ...shot,
      text: toolDescription(shot.text, input),
      id: randomUUID(),
    }));
    const issue = beatsIssue(shots, input.seconds);
    assert(!issue, 'INVALID_SHOTS', issue);
    return { shots };
  }

  private assertFiles(media: ToolMedia[]) {
    for (const item of media) {
      const file = this.db.require<MediaFile>('file', item.fileId);
      assert(
        file.mime.startsWith(`${item.kind}/`),
        'INVALID_MEDIA',
        `${item.name} 的文件类型不正确，请重新选择。`,
      );
      this.media.resolve(item.fileId);
    }
  }

  private parameters(snapshot: GenerationSnapshot, names: string[]) {
    const extraEntries = Object.entries(snapshot.tool?.extraParams ?? {}).map(
      ([key, value]) => [exposedParamKey(key), value] as const,
    );
    return {
      ...snapshot.videoSpec,
      prompt: snapshot.prompt,
      negativePrompt: snapshot.tool?.musicOptions?.negativePrompt ?? '',
      lyrics: snapshot.tool?.musicOptions?.lyrics ?? '',
      generationMode: snapshot.mode,
      durationSeconds: snapshot.plannedSeconds,
      seed: snapshot.seed,
      ...Object.fromEntries(extraEntries),
      ...toolMediaParameters(
        snapshot.tool!.input,
        snapshot.tool!.media,
        names,
        snapshot.tool!.kind !== 'h3-video',
      ),
    };
  }

  private async rewrite(
    input: H3ToolInput,
    workflow: Workflow,
    media: ToolMedia[],
    signal: AbortSignal,
  ) {
    const generated = toolGenerationInput(input);
    const values = Object.fromEntries(
      operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY).map((key) => [key, '']),
    );
    const counts = { image: 0, video: 0, audio: 0 };
    const manifest = media.map((item) => ({
      label: `<${item.kind === 'image' ? 'Picture' : item.kind === 'video' ? 'Video' : 'Audio'} ${++counts[item.kind]}>`,
      name: item.name,
      kind: item.kind,
    }));
    Object.assign(values, {
      generation_mode: input.mode,
      mode_requirements: MODE_REQUIREMENTS[input.mode],
      h3_format: H3_FORMATS[input.mode],
      target_seconds: generated.seconds,
      video_target_seconds: generated.seconds,
      segment_seconds_fixed: generated.seconds.toFixed(2),
      reference_assets: JSON.stringify(manifest.filter((item) => item.kind !== 'audio')),
      reference_audios: JSON.stringify(manifest.filter((item) => item.kind === 'audio')),
      first_frame: JSON.stringify(['I2VA', 'FL2VA'].includes(input.mode) ? manifest[0] : null),
      last_frame: JSON.stringify(
        input.mode === 'L2VA' ? manifest[0] : input.mode === 'FL2VA' ? manifest[1] : null,
      ),
      context_json: JSON.stringify({
        mode: input.mode,
        seconds: generated.seconds,
        prompt: toolPrompt(input),
        input_manifest: manifest,
      }),
    });
    const request = buildRewriteRequest(this.db, {
      workflow: { ...workflow, promptAdapterId: BUILTIN_ADAPTER_IDS.h3 },
      mode: input.mode,
      values,
      description: toolPrompt(input),
      language: 'en',
    });
    const { provider, model } = this.settings.resolveModel();
    // 只比较实际改写请求及其语义依赖；种子、输出尺寸和执行机器不会改变这次文字请求。
    const signature = createHash('sha256')
      .update(
        JSON.stringify({
          version: 1,
          source: toolPrompt(input),
          messages: request.messages,
          template: request.operationRevision,
          mode: input.mode,
          seconds: generated.seconds,
          media: media.map(({ fileId, kind }) => ({ fileId, kind })),
          provider: { id: provider.id, baseUrl: provider.baseUrl, apiType: provider.apiType },
          model: {
            id: model.id,
            model: model.model,
            temperature: model.temperature,
            maxTokens: model.maxTokens,
            tokenLimitField: model.tokenLimitField,
          },
        }),
      )
      .digest('hex');
    const cacheId = `h3-rewrite:${signature}`;
    const cached = this.db.get<{ prompt: string }>('h3_tool_rewrite', cacheId)?.data;
    if (typeof cached?.prompt === 'string' && cached.prompt.trim()) return cached.prompt;
    const shared =
      this.inFlightRewrites.get(cacheId) ?? this.startRewrite(cacheId, request, provider, model);
    shared.waiters++;
    // 相同输入可以共享文字请求；取消其中一条必须立即退出，最后一条退出时才中止网络请求。
    return new Promise<string>((resolve, reject) => {
      const cancel = () => {
        shared.waiters--;
        if (shared.waiters === 0 && this.inFlightRewrites.get(cacheId) === shared) {
          this.inFlightRewrites.delete(cacheId);
          this.llm.cancel(shared.requestId);
        }
        reject(signal.reason);
      };
      signal.addEventListener('abort', cancel, { once: true });
      void shared.result
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', cancel));
    });
  }

  private startRewrite(
    cacheId: string,
    request: ReturnType<typeof buildRewriteRequest>,
    provider: Provider,
    model: ModelConfig,
  ) {
    const requestId = randomUUID();
    const result = this.llm
      .withCancellation(requestId, async () => {
        const raw = await this.llm.generate(provider, model, request.messages, {
          stage: 'H3 工具 · 提示词整理',
          template: request.template,
        });
        const written = parseGeneratedPrompts(raw, 'en');
        assert(written.en?.trim(), 'EMPTY_PROMPT', 'H3 格式整理未返回有效提示词。');
        return written.en!;
      })
      .then((prompt) => {
        this.db.put('h3_tool_rewrite', cacheId, { prompt });
        return prompt;
      })
      .finally(() => {
        if (this.inFlightRewrites.get(cacheId)?.requestId === requestId)
          this.inFlightRewrites.delete(cacheId);
      });
    const shared = { requestId, result, waiters: 0 };
    this.inFlightRewrites.set(cacheId, shared);
    return shared;
  }

  private enqueue(snapshot: GenerationSnapshot, jobId: string = randomUUID()): Job {
    // projectId 仅保留任务执行接口要求的作用域标识；不创建项目记录，也不挂在项目树下。
    const job = this.db.put(
      'job',
      jobId,
      {
        projectId: H3_TOOL_SCOPE,
        status: 'created',
        snapshot,
        correlationId: randomUUID(),
        sourceRevision: 0,
        resultIds: [],
      },
      0,
    ).data as Job;
    this.notify({ type: 'job.updated', payload: { jobId: job.id, status: job.status } });
    return job;
  }
}
