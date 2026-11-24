/**
 * 字幕识别模型（whisper.cpp 的 ggml 模型文件）的获取与登记。
 * 模型有一百多 MB，不随安装包分发：用户在设置里一键下载到应用数据目录的 models 文件夹，
 * 或用系统文件对话框选择本地已有的模型文件。登记的路径存在 preference 记录里，
 * 文件被删除后视为未配置。下载在后台进行，进度通过 subtitles.model 事件推送给界面。
 * 识别方式也在这里登记：本地 whisper，或 LLM 提供商里标为“语音识别”的模型（API）。
 */
import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  assert,
  StudioError,
  type ModelConfig,
  type ModelRef,
  type Provider,
} from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { apiTranscribe, type ClipAudio } from './subtitle-api-transcriber';
import { whisperTranscribe } from './subtitle-transcriber';
import { readWhisperModelHeader } from './whisper-model-header';
import type { TranscriptCue } from './subtitles';
import type { LlmLogger } from '../logs/console';

/** 自动识别原声语言需要多语言词表。 */
export const DEFAULT_SUBTITLE_MODEL = {
  fileName: 'ggml-base.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
  label: 'Whisper base（多语言，约 148 MB）',
};

export type SubtitleEngine = 'local' | 'api';

/** 识别一个片段的台词；cacheKey 区分识别方式和模型，换了模型时识别缓存失效。 */
export interface SubtitleRecognizer {
  cacheKey: string;
  transcribe: (input: ClipAudio) => Promise<TranscriptCue[]>;
}

interface SavedPreference {
  path?: string;
  engine?: SubtitleEngine;
  modelRef?: ModelRef;
  paddingMs?: number;
}

export interface SubtitleModelStatus {
  /** 识别方式，未设置时为本地 whisper。 */
  engine: SubtitleEngine;
  /** API 识别使用的语音识别模型。 */
  modelRef?: ModelRef;
  /** 字幕在开口前提前显示、说完后延后消失的毫秒数（前后相同）。 */
  paddingMs: number;
  /** 可用的模型文件路径；未配置或文件已不存在时为空。 */
  path?: string;
  sizeBytes?: number;
  downloading: boolean;
  receivedBytes?: number;
  totalBytes?: number;
  /** 最近一次下载失败的原因。 */
  error?: string;
  label: string;
}

const PREFERENCE_ID = 'subtitle-model';
/** 字幕提前 / 延后的默认值和上限（毫秒）。 */
export const DEFAULT_SUBTITLE_PADDING_MS = 200;
export const MAX_SUBTITLE_PADDING_MS = 2000;
// 进度事件最多每 300 毫秒推送一次，避免下载时频繁重绘设置页。
const PROGRESS_INTERVAL_MS = 300;

export class SubtitleModelService {
  private download_?: {
    controller: AbortController;
    result: Promise<string>;
    receivedBytes: number;
    totalBytes?: number;
  };
  private lastError?: string;

  constructor(
    private db: StudioDb,
    private modelDir: string,
    private notify: (event: unknown) => void,
    private options: {
      source?: { url: string; fileName?: string };
      /** 按引用取出语音识别模型和带凭据的提供商；模型不可用时抛错。 */
      resolveSpeechModel?: (ref: ModelRef) => { provider: Provider; model: ModelConfig };
      /** API 识别请求写进控制台日志。 */
      logs?: LlmLogger;
    } = {},
  ) {}

  private saved(): SavedPreference {
    return this.db.get<SavedPreference>('preference', PREFERENCE_ID)?.data ?? {};
  }

  private save(patch: SavedPreference) {
    this.db.put('preference', PREFERENCE_ID, { ...this.saved(), ...patch });
  }

  status(): SubtitleModelStatus {
    const saved = this.saved();
    const usable = saved.path && existsSync(saved.path) ? saved.path : undefined;
    return {
      engine: saved.engine ?? 'local',
      modelRef: saved.modelRef,
      paddingMs: saved.paddingMs ?? DEFAULT_SUBTITLE_PADDING_MS,
      path: usable,
      sizeBytes: usable ? statSync(usable).size : undefined,
      downloading: !!this.download_,
      receivedBytes: this.download_?.receivedBytes,
      totalBytes: this.download_?.totalBytes,
      error: this.lastError,
      label: DEFAULT_SUBTITLE_MODEL.label,
    };
  }

  /** 识别前取模型路径；没有可用模型时提示去设置里下载。 */
  requirePath() {
    const path = this.status().path;
    assert(
      path,
      'SUBTITLE_MODEL_MISSING',
      '还没有字幕识别模型，请先在“设置 → 字幕识别”中下载或选择模型文件。',
    );
    return path;
  }

  /** 登记本地模型文件：只接受 whisper.cpp 的 ggml 模型，避免选错文件后识别时才报错。 */
  async choose(input: { path?: string }) {
    assert(input?.path, 'INVALID_PATH');
    const header = await readWhisperModelHeader(input.path).catch(() => {
      throw new StudioError('INVALID_MODEL', '无法读取所选文件。');
    });
    assert(header, 'INVALID_MODEL', '所选文件不是 whisper.cpp 模型（ggml-*.bin）。');
    this.save({ path: input.path });
    this.lastError = undefined;
    return this.publish();
  }

  /** 切换识别方式；选 API 时必须指定一个语音识别模型。 */
  setEngine(input: { engine?: SubtitleEngine; modelRef?: ModelRef }) {
    assert(
      input?.engine === 'local' || input?.engine === 'api',
      'INVALID_ENGINE',
      '请选择有效的识别方式。',
    );
    if (input.engine === 'api') {
      assert(input.modelRef, 'SUBTITLE_MODEL_MISSING', '请选择语音识别模型。');
      this.resolveApiModel(input.modelRef);
    }
    this.save({
      engine: input.engine,
      modelRef:
        input.engine === 'api' && input.modelRef
          ? { providerId: input.modelRef.providerId, modelId: input.modelRef.modelId }
          : this.saved().modelRef,
    });
    return this.publish();
  }

  /** 设置字幕提前显示、延后消失的毫秒数；只影响之后生成的字幕，不需要重新识别。 */
  setPadding(input: { paddingMs?: number }) {
    const paddingMs = input?.paddingMs;
    assert(
      typeof paddingMs === 'number' &&
        Number.isInteger(paddingMs) &&
        paddingMs >= 0 &&
        paddingMs <= MAX_SUBTITLE_PADDING_MS,
      'INVALID_PADDING',
      `请填写 0–${MAX_SUBTITLE_PADDING_MS} 之间的整数毫秒。`,
    );
    this.save({ paddingMs });
    return this.publish();
  }

  /** 识别时取当前识别方式；模型未配置或不可用时提示去设置。 */
  async recognizer(onPrepare?: () => void): Promise<SubtitleRecognizer> {
    const status = this.status();
    if (status.engine === 'api') {
      assert(
        status.modelRef,
        'SUBTITLE_MODEL_MISSING',
        '还没有选择语音识别模型，请先在“设置 → 字幕识别”中选择。',
      );
      const { provider, model } = this.resolveApiModel(status.modelRef);
      return {
        cacheKey: `api:${provider.id}:${model.id}:${model.model}`,
        transcribe: (input) => apiTranscribe(provider, model, input, this.options.logs),
      };
    }
    let modelPath = this.requirePath();
    const header = await readWhisperModelHeader(modelPath);
    assert(header, 'INVALID_MODEL', '所选文件不是 whisper.cpp 模型（ggml-*.bin）。');
    if (!header.multilingual) {
      // 老版本默认安装英文模型。原文件保留，首次识别复用或下载多语言模型。
      onPrepare?.();
      const target = await this.downloadPath();
      if (existsSync(target) && (await readWhisperModelHeader(target))?.multilingual) {
        if (this.saved().path === modelPath) this.save({ path: target });
        modelPath = target;
      } else {
        modelPath = await this.startDownload();
      }
    }
    return {
      cacheKey: `local:${modelPath}:${statSync(modelPath).size}`,
      transcribe: (input) => whisperTranscribe({ ...input, modelPath }),
    };
  }

  private resolveApiModel(ref: ModelRef) {
    assert(
      this.options.resolveSpeechModel,
      'SUBTITLE_MODEL_MISSING',
      '语音识别模型不可用，请在“设置 → 字幕识别”中重新选择。',
    );
    return this.options.resolveSpeechModel(ref);
  }

  /** 开始后台下载默认 whisper 模型；已在下载时直接返回当前状态。 */
  download() {
    void this.startDownload().catch(() => {});
    return this.status();
  }

  private async downloadPath() {
    const name = this.options.source?.fileName ?? DEFAULT_SUBTITLE_MODEL.fileName;
    let target = join(this.modelDir, name);
    // 用户可以重命名本地文件，升级时不能覆盖恰好用了默认文件名的英文模型。
    for (
      let index = 1;
      existsSync(target) && !(await readWhisperModelHeader(target))?.multilingual;
      index++
    ) {
      target = join(this.modelDir, `multilingual-${index}-${name}`);
    }
    return target;
  }

  private startDownload() {
    if (this.download_) return this.download_.result;
    const controller = new AbortController();
    const result = this.run(controller, this.saved().path);
    this.download_ = { controller, receivedBytes: 0, result };
    this.lastError = undefined;
    this.publish();
    return result;
  }

  cancelDownload() {
    this.download_?.controller.abort();
    return this.status();
  }

  dispose() {
    this.download_?.controller.abort();
  }

  private publish() {
    const status = this.status();
    this.notify({ type: 'subtitles.model', payload: status });
    return status;
  }

  private async run(controller: AbortController, previousPath: string | undefined) {
    try {
      await mkdir(this.modelDir, { recursive: true });
      const source = this.options.source ?? DEFAULT_SUBTITLE_MODEL;
      const target = await this.downloadPath();
      await this.fetchFile(controller, source.url, target);
      if (this.saved().path === previousPath) this.save({ path: target });
      return target;
    } catch (error) {
      this.lastError = controller.signal.aborted
        ? undefined
        : error instanceof StudioError
          ? error.message
          : '模型下载中断，请重试。';
      throw new StudioError('MODEL_DOWNLOAD_FAILED', this.lastError ?? '已取消下载。');
    } finally {
      this.download_ = undefined;
      this.publish();
    }
  }

  /** 下载一个文件：先写 .part，完整后改名；失败时删除不完整的文件。 */
  private async fetchFile(controller: AbortController, url: string, target: string) {
    const partial = target + '.part';
    let lastPublishMs = 0;
    if (this.download_) Object.assign(this.download_, { receivedBytes: 0, totalBytes: undefined });
    this.publish();
    try {
      const response = await fetch(url, { signal: controller.signal }).catch((error) => {
        if (controller.signal.aborted) throw error;
        throw new StudioError('MODEL_DOWNLOAD_FAILED', '无法连接模型下载地址，请检查网络。');
      });
      if (!response.ok || !response.body)
        throw new StudioError('MODEL_DOWNLOAD_FAILED', `模型下载失败（HTTP ${response.status}）。`);
      const total = Number(response.headers.get('content-length'));
      if (this.download_ && Number.isFinite(total) && total > 0) this.download_.totalBytes = total;
      const body = Readable.fromWeb(response.body as any);
      body.on('data', (chunk: Buffer) => {
        if (!this.download_) return;
        this.download_.receivedBytes += chunk.length;
        const nowMs = Date.now();
        if (nowMs - lastPublishMs < PROGRESS_INTERVAL_MS) return;
        lastPublishMs = nowMs;
        this.publish();
      });
      await pipeline(body, createWriteStream(partial), { signal: controller.signal });
      assert(
        (await readWhisperModelHeader(partial))?.multilingual,
        'INVALID_MODEL',
        '下载的文件不是多语言字幕模型，请重试。',
      );
      await rename(partial, target);
    } catch (error) {
      await unlink(partial).catch(() => {});
      throw error;
    }
  }
}
