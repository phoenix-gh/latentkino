import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import OpenAI, { toFile, type APIError } from 'openai';
import type {
  ImageEditParamsNonStreaming,
  ImageGenerateParamsNonStreaming,
} from 'openai/resources/images';
import { assert, StudioError, type Provider } from '../../shared/domain';
import { createOpenAiClient } from '../settings/openai-client';
import type { LlmLogger } from '../logs/console';
import type { LlmLogContext } from '../../shared/llm-log';

const MAX_IMAGE_BYTES = 64_000_000;
const MAX_BASE64_LENGTH = 90_000_000;
const MAX_ERROR_DETAIL_LENGTH = 600;

export interface ImageApiItem {
  b64_json?: string;
  url?: string;
}

interface ImageApiInput {
  model: string;
  prompt: string;
  size?: string;
  timeoutMs?: number;
  references?: { path: string; mime: string }[];
  signal?: AbortSignal;
  /** 写入控制台日志的业务上下文（环节、项目、素材等）。 */
  logContext?: LlmLogContext;
}

/** 单次请求中只有底层调用知道的信息，用于写日志。 */
interface ImageRequestTrace {
  httpStatus?: number;
}

function imageServiceErrorDetails(error: APIError, provider: Provider) {
  const payload: unknown = error.error;
  const fields =
    payload !== null && typeof payload === 'object'
      ? (payload as Record<string, unknown>)
      : undefined;
  const message =
    typeof payload === 'string'
      ? payload
      : typeof fields?.message === 'string'
        ? fields.message
        : '';
  const code =
    typeof fields?.code === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(fields.code)
      ? fields.code
      : '';
  const rawDetail = [code, message].filter(Boolean).join('：');
  const safetyRejected =
    /safety_violations|rejected by the safety system|content_policy_violation|safety_policy_violation/i.test(
      rawDetail,
    );
  const secrets: string[] = [];
  if (provider.apiKey) secrets.push(provider.apiKey);
  for (const header of provider.headers ?? []) {
    if (
      !header.enabled ||
      !(header.sensitive || /authorization|api.?key|token|secret|cookie/i.test(header.name))
    ) {
      continue;
    }
    secrets.push(header.value);
    const authentication = header.value.match(/^(?:Bearer|Token|Basic)\s+(.+)$/i);
    if (authentication) {
      secrets.push(authentication[1]);
      if (/^Basic\s/i.test(header.value)) {
        const decoded = Buffer.from(authentication[1], 'base64').toString('utf8');
        secrets.push(decoded, ...decoded.split(':').filter(Boolean));
      }
    }
    if (/cookie/i.test(header.name)) {
      for (const item of header.value.split(';')) {
        const separatorIndex = item.indexOf('=');
        if (separatorIndex >= 0) {
          secrets.push(
            item
              .slice(separatorIndex + 1)
              .trim()
              .replace(/^"|"$/g, ''),
          );
        }
      }
    }
  }
  const credentials = [...new Set(secrets.filter(Boolean))].sort(
    (first, second) => second.length - first.length,
  );
  // 只展示服务的文字原因，先去除可能被回显的凭据再截断，避免切出半段密钥。
  const redacted = credentials
    .reduce((text, secret) => text.split(secret).join('[已隐藏]'), rawDetail)
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim();
  const detail =
    redacted.length > MAX_ERROR_DETAIL_LENGTH
      ? redacted.slice(0, MAX_ERROR_DETAIL_LENGTH) + '…'
      : redacted;
  return { detail, safetyRejected };
}

/** 只处理图片协议与字节下载；任务状态、结果保存和下载恢复由调用方负责。 */
export class OpenAiImageClient {
  constructor(
    private provider: Provider,
    private logs?: LlmLogger,
  ) {}

  /**
   * 生图请求与文字请求写同一份控制台日志：请求里放可读的提示词、尺寸和参考图文件名，
   * 返回只记图片数量与格式；图片 base64 和凭据都不进入日志。
   */
  async generate(input: ImageApiInput): Promise<ImageApiItem[]> {
    const references = input.references ?? [];
    const endpoint =
      this.provider.baseUrl.replace(/\/+$/, '') +
      (references.length ? '/images/edits' : '/images/generations');
    const logId = this.logs?.start({
      provider: this.provider.name,
      model: input.model,
      endpoint,
      context: input.logContext ?? {},
      request: {
        model: input.model,
        input: input.prompt,
        n: 1,
        size: input.size ?? 'auto',
        references: references.map((reference) => basename(reference.path)),
      },
    });
    const trace: ImageRequestTrace = {};
    try {
      const items = await this.request(input, trace);
      if (logId) {
        this.logs?.finish(logId, {
          status: 'succeeded',
          response: {
            images: items.length,
            formats: items.map((item) => (item.b64_json ? 'b64_json' : 'url')),
          },
        });
      }
      return items;
    } catch (error) {
      if (logId) {
        this.logs?.finish(logId, {
          status: input.signal?.aborted ? 'interrupted' : 'failed',
          httpStatus: trace.httpStatus,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
  }

  private async request(input: ImageApiInput, trace: ImageRequestTrace): Promise<ImageApiItem[]> {
    const timeoutMs = input.timeoutMs ?? 600000;
    const signal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    const references = input.references ?? [];
    const hasReferences = references.length > 0;
    const client = createOpenAiClient({
      ...this.provider,
      // multipart 的 boundary 由 SDK 生成，不能沿用供应商的 JSON 头。
      headers: hasReferences
        ? this.provider.headers.filter((header) => header.name.toLowerCase() !== 'content-type')
        : this.provider.headers,
    });
    const parameters = {
      model: input.model,
      prompt: input.prompt,
      n: 1,
      ...(input.size && input.size !== 'auto' ? { size: input.size } : {}),
    };
    const options = { signal, timeout: timeoutMs, fetchOptions: { redirect: 'error' as const } };
    let response: Response;
    try {
      if (hasReferences) {
        const images = [];
        for (const reference of references) {
          const bytes = await readFile(reference.path, { signal });
          images.push(await toFile(bytes, basename(reference.path), { type: reference.mime }));
        }
        signal.throwIfAborted();
        // 兼容网关可配置额外尺寸；只在 SDK 类型边界放宽枚举，不修改用户选择。
        response = await client.images
          .edit({ ...parameters, image: images } as ImageEditParamsNonStreaming, options)
          .asResponse();
      } else {
        response = await client.images
          .generate(parameters as ImageGenerateParamsNonStreaming, options)
          .asResponse();
      }
    } catch (error) {
      if (error instanceof OpenAI.APIError && error.status !== undefined) {
        trace.httpStatus = error.status;
        const details = imageServiceErrorDetails(error, this.provider);
        const guidance = details.safetyRejected
          ? '图片服务的安全审核拒绝了本次请求，请检查提示词或参考图。'
          : '请检查模型、权限和生成参数。';
        throw new StudioError(
          'IMAGE_REJECTED',
          `图片服务返回 HTTP ${error.status}，${guidance}${details.detail ? ` 服务说明：${details.detail}` : ''}`,
        );
      }
      throw error;
    }
    // 网络断开或成功响应无法解析时，调用方必须保留“结果不明”，不能当作安全重试的拒绝。
    const result: unknown = await response.json();
    const items =
      result !== null && typeof result === 'object' && 'data' in result ? result.data : undefined;
    assert(Array.isArray(items), 'NO_IMAGE', '服务没有返回图片。');
    const candidates: ImageApiItem[] = items
      .filter(
        (item): item is ImageApiItem =>
          item !== null &&
          typeof item === 'object' &&
          ((typeof item.b64_json === 'string' && item.b64_json.trim().length > 0) ||
            (typeof item.url === 'string' && item.url.trim().length > 0)),
      )
      .slice(0, 4)
      .map((item) => ({
        ...(typeof item.b64_json === 'string' && item.b64_json.trim()
          ? { b64_json: item.b64_json }
          : {}),
        ...(typeof item.url === 'string' && item.url.trim() ? { url: item.url } : {}),
      }));
    assert(candidates.length, 'NO_IMAGE', '服务没有返回图片。');
    return candidates;
  }

  async download(
    item: ImageApiItem,
    signal?: AbortSignal,
  ): Promise<{ bytes: Buffer; extension: string }> {
    return OpenAiImageClient.download(item, signal);
  }

  static async download(
    item: ImageApiItem,
    signal?: AbortSignal,
  ): Promise<{ bytes: Buffer; extension: string }> {
    signal?.throwIfAborted();
    let bytes: Buffer;
    if (typeof item.b64_json === 'string') {
      assert(item.b64_json.length < MAX_BASE64_LENGTH, 'IMAGE_TOO_LARGE', '返回图片过大。');
      bytes = Buffer.from(item.b64_json, 'base64');
      assert(bytes.length < MAX_IMAGE_BYTES, 'IMAGE_TOO_LARGE', '返回图片过大。');
    } else {
      assert(typeof item.url === 'string', 'INVALID_IMAGE_URL', '服务没有返回有效图片地址。');
      let url: URL;
      try {
        url = new URL(item.url);
      } catch {
        throw new StudioError('INVALID_IMAGE_URL', '服务返回的图片地址无效。');
      }
      assert(
        ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password,
        'INVALID_IMAGE_URL',
        '服务返回的图片地址无效。',
      );
      // 结果地址可能属于独立存储服务，下载绝不转发生成服务的认证头。
      const response = await fetch(url, {
        redirect: 'error',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(60000)])
          : AbortSignal.timeout(60000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new StudioError('IMAGE_DOWNLOAD_FAILED', '图片下载失败，可以重新下载。');
      }
      if (Number(response.headers.get('content-length')) >= MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        throw new StudioError('IMAGE_TOO_LARGE', '返回图片过大。');
      }
      assert(response.body, 'IMAGE_DOWNLOAD_FAILED', '图片下载失败，可以重新下载。');
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        assert(size < MAX_IMAGE_BYTES, 'IMAGE_TOO_LARGE', '返回图片过大。');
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
    return { bytes, extension };
  }
}
