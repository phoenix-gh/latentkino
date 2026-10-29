import { readFile, open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import OpenAI, { toFile } from 'openai';
import type { VideoCreateParams } from 'openai/resources/videos';
import { assert, StudioError, type Provider } from '../../shared/domain';
import { createOpenAiClient } from '../settings/openai-client';

const MAX_VIDEO_BYTES = 512_000_000;
const MAX_REFERENCE_BYTES = 32_000_000;

export interface VideoApiStatus {
  id: string;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'unknown';
  progress?: number;
}

interface VideoApiInput {
  model: string;
  prompt: string;
  seconds: number;
  size: string;
  timeoutMs: number;
  reference?: { path: string; mime: string };
  signal?: AbortSignal;
}

function requestOptions(timeoutMs: number, signal?: AbortSignal) {
  return {
    timeout: timeoutMs,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
    fetchOptions: { redirect: 'error' as const },
  };
}

function videoStatus(value: unknown): VideoApiStatus {
  const payload =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  assert(
    typeof payload?.id === 'string' && payload.id.trim() && payload.id.length <= 512,
    'VIDEO_RESPONSE_INVALID',
    '视频服务未返回有效任务编号，请在提供商核对请求结果。',
  );
  const state =
    payload.status === 'in_progress'
      ? 'running'
      : payload.status === 'queued' || payload.status === 'completed' || payload.status === 'failed'
        ? payload.status
        : 'unknown';
  return {
    id: payload.id,
    state,
    ...(typeof payload.progress === 'number' && Number.isFinite(payload.progress)
      ? { progress: Math.max(0, Math.min(100, payload.progress)) }
      : {}),
  };
}

/** 仅封装兼容 Videos 的服务商协议；付费提交、轮询与媒体入库由执行器管理。 */
export class OpenAiVideoClient {
  private submissionClient: OpenAI;

  constructor(private provider: Provider) {
    this.submissionClient = createOpenAiClient({
      ...provider,
      // Videos 的创建请求始终使用 multipart，boundary 只能由 SDK 生成。
      headers: provider.headers.filter((header) => header.name.toLowerCase() !== 'content-type'),
    });
  }

  /** 文件读取与大小校验都在本地完成，成功后调用方才能进入可能已付费的提交状态。 */
  async prepare(input: VideoApiInput): Promise<VideoCreateParams> {
    const options = requestOptions(input.timeoutMs, input.signal);
    const parameters: Record<string, unknown> = {
      model: input.model,
      prompt: input.prompt,
      seconds: String(input.seconds),
      size: input.size,
    };
    if (input.reference) {
      const referenceStat = await stat(input.reference.path);
      assert(
        referenceStat.isFile() &&
          referenceStat.size > 0 &&
          referenceStat.size <= MAX_REFERENCE_BYTES,
        'VIDEO_REFERENCE_TOO_LARGE',
        '视频首帧应为不超过 32 MB 的图片。',
      );
      const bytes = await readFile(input.reference.path, { signal: options.signal });
      assert(
        bytes.length <= MAX_REFERENCE_BYTES,
        'VIDEO_REFERENCE_TOO_LARGE',
        '视频首帧应为不超过 32 MB 的图片。',
      );
      parameters.input_reference = await toFile(bytes, basename(input.reference.path), {
        type: input.reference.mime,
      });
    }
    return parameters as unknown as VideoCreateParams;
  }

  async submit(
    parameters: VideoCreateParams,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<VideoApiStatus> {
    try {
      // 兼容服务允许自己的模型、时长和尺寸；只在 SDK 枚举边界放宽类型。
      const response = await this.submissionClient.videos.create(
        parameters,
        requestOptions(timeoutMs, signal),
      );
      return videoStatus(response);
    } catch (error) {
      if (
        error instanceof OpenAI.APIError &&
        error.status !== undefined &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      ) {
        throw new StudioError(
          'VIDEO_REJECTED',
          `视频服务返回 HTTP ${error.status}，请检查模型、权限和生成参数。`,
        );
      }
      // 超时、断线和 5xx 都可能发生在服务已接受任务之后，调用方不能再次 POST。
      throw error;
    }
  }

  async query(id: string, timeoutMs: number, signal?: AbortSignal): Promise<VideoApiStatus> {
    const response = await createOpenAiClient(this.provider).videos.retrieve(
      id,
      requestOptions(timeoutMs, signal),
    );
    const result = videoStatus(response);
    assert(
      result.id === id,
      'VIDEO_RESPONSE_INVALID',
      '视频服务返回了不同的任务编号，请核对提供商记录。',
    );
    return result;
  }

  async download(id: string, path: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const response = await createOpenAiClient(this.provider).videos.downloadContent(
      id,
      { variant: 'video' },
      requestOptions(timeoutMs, signal),
    );
    assert(response.body, 'VIDEO_DOWNLOAD_FAILED', '视频结果没有可下载的内容。');
    if (Number(response.headers.get('content-length')) > MAX_VIDEO_BYTES) {
      await response.body.cancel();
      throw new StudioError('VIDEO_TOO_LARGE', '返回视频超过 512 MB，请在提供商下载。');
    }
    const file = await open(path, 'w');
    let bytes = 0;
    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        assert(
          bytes <= MAX_VIDEO_BYTES,
          'VIDEO_TOO_LARGE',
          '返回视频超过 512 MB，请在提供商下载。',
        );
        await file.writeFile(chunk);
      }
      assert(bytes > 0, 'VIDEO_DOWNLOAD_FAILED', '视频结果为空，可重新下载。');
    } finally {
      await file.close();
    }
  }
}
