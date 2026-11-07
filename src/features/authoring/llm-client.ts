import { APIError } from 'openai';
import { Stream } from 'openai/streaming';
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions';
import type {
  ResponseCreateParamsNonStreaming,
  ResponseCreateParamsStreaming,
} from 'openai/resources/responses/responses';
import { readLlmStopReason, readLlmText, type LlmStopReason } from '../../shared/llm-protocol';
import { assert, StudioError, type Provider, type ModelConfig } from '../../shared/domain';
import type { LlmLogger } from '../logs/console';
import type { LlmLogContext } from '../../shared/llm-log';
import { createOpenAiClient } from '../settings/openai-client';
export type LlmContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmContentPart[];
}
export interface LlmGenerateOptions {
  /**
   * 提供时以流式请求，每收到一段文字就回调一次到目前为止的全文；
   * 服务不支持流式而改用普通请求时，拿到结果后回调一次全文。
   */
  onText?: (text: string) => void;
}
/** 服务在返回任何内容前拒绝流式请求的状态码：请求未被处理，改用普通请求不会重复计费。 */
const STREAM_REJECTED_STATUSES = [400, 415, 422];

/**
 * 输出被截断时的错误：截断的结果不完整，不交给后续解析保存。
 * 内容过滤多数是模型侧的拦截（例如 Gemini 复述长模板触发的过滤），换模型通常能解决。
 */
function truncationError(reason: LlmStopReason) {
  return reason === 'content_filter'
    ? new StudioError(
        'LLM_OUTPUT_FILTERED',
        '模型服务的内容过滤截断了输出（content_filter），结果不完整，未保存。请换一个模型再试。',
      )
    : new StudioError(
        'LLM_OUTPUT_TRUNCATED',
        '输出超过模型的长度上限被截断，结果不完整，未保存。请调大模型的最大输出或换一个模型。',
      );
}

/** 普通（非流式）响应被截断时抛出对应错误。 */
function assertNotTruncated(data: unknown, apiType: 'chat-completions' | 'responses') {
  const reason = readLlmStopReason(data, apiType);
  if (reason) throw truncationError(reason);
}

export class LlmClient {
  private readonly cancellation = new AsyncLocalStorage<AbortController>();
  private readonly activeRequests = new Map<string, AbortController>();

  constructor(private logs?: LlmLogger) {}

  async withCancellation<T>(requestId: string | undefined, action: () => Promise<T>): Promise<T> {
    if (!requestId) return action();
    assert(!this.activeRequests.has(requestId), 'DUPLICATE_REQUEST', '该请求正在执行。');
    const controller = new AbortController();
    this.activeRequests.set(requestId, controller);
    try {
      return await this.cancellation.run(controller, async () => {
        const result = await action();
        assert(!controller.signal.aborted, 'LLM_CANCELLED', '已取消编写。');
        return result;
      });
    } finally {
      this.activeRequests.delete(requestId);
    }
  }

  cancel(requestId: string) {
    const controller = this.activeRequests.get(requestId);
    controller?.abort();
    return { cancelled: !!controller };
  }
  /**
   * 发起流式请求并累积文字，每收到一段就回调到目前为止的全文。
   * 服务在返回任何内容前以 400/415/422 拒绝时返回 undefined，由调用方改用普通请求；
   * 网关忽略 stream 直接返回普通 JSON 时按普通响应读取，不重发。
   * 其他错误原样抛出，由调用方换成面向用户的错误。
   */
  private async streamText(
    client: ReturnType<typeof createOpenAiClient>,
    body: Record<string, unknown>,
    responses: boolean,
    requestOptions: { timeout: number; signal: AbortSignal },
    onText: (text: string) => void,
  ): Promise<string | undefined> {
    let response: Response;
    try {
      const request = responses
        ? client.responses.create(body as unknown as ResponseCreateParamsStreaming, requestOptions)
        : client.chat.completions.create(
            body as unknown as ChatCompletionCreateParamsStreaming,
            requestOptions,
          );
      response = await request.asResponse();
    } catch (error) {
      if (
        error instanceof APIError &&
        typeof error.status === 'number' &&
        STREAM_REJECTED_STATUSES.includes(error.status)
      )
        return undefined;
      throw error;
    }
    if (!/text\/event-stream/i.test(response.headers.get('content-type') ?? '')) {
      const raw = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new StudioError('LLM_INVALID_RESPONSE', '模型服务没有返回有效的 JSON 响应。');
      }
      assertNotTruncated(data, responses ? 'responses' : 'chat-completions');
      const plain = readLlmText(data, responses ? 'responses' : 'chat-completions');
      if (plain.trim()) onText(plain.trim());
      return plain;
    }
    const controller = new AbortController();
    requestOptions.signal.addEventListener('abort', () => controller.abort(), { once: true });
    const stream = Stream.fromSSEResponse<any>(response, controller);
    let text = '';
    // 流式的截断原因：Responses 以 response.incomplete 结束，Chat Completions 写在最后一块的 finish_reason。
    let stopReason: LlmStopReason | undefined;
    for await (const event of stream) {
      if (responses && (event?.type === 'response.failed' || event?.type === 'error'))
        throw new StudioError('LLM_REQUEST_FAILED', '模型生成中途失败，请重新生成。');
      if (responses && event?.type === 'response.incomplete')
        stopReason = readLlmStopReason({ status: 'incomplete', ...event.response }, 'responses');
      if (!responses) stopReason = readLlmStopReason(event, 'chat-completions') ?? stopReason;
      const delta = responses
        ? event?.type === 'response.output_text.delta'
          ? event.delta
          : undefined
        : event?.choices?.[0]?.delta?.content;
      if (typeof delta !== 'string' || !delta) continue;
      text += delta;
      onText(text);
    }
    if (stopReason) throw truncationError(stopReason);
    return text;
  }

  async generate(
    provider: Provider,
    model: ModelConfig,
    messages: LlmMessage[],
    context: LlmLogContext = {},
    options: LlmGenerateOptions = {},
  ): Promise<string> {
    const responses = provider.apiType === 'responses';
    const input = messages.map((message) => ({
      role: message.role,
      content: (typeof message.content === 'string'
        ? [{ type: 'text' as const, text: message.content }]
        : message.content
      ).map((part) =>
        part.type === 'text'
          ? { type: 'input_text', text: part.text }
          : { type: 'input_image', image_url: part.image_url.url },
      ),
    }));
    const body: Record<string, unknown> = {
      model: model.model,
      ...(responses ? { input } : { messages }),
      stream: !!options.onText,
    };
    if (model.temperature !== undefined) body.temperature = model.temperature;
    if (model.maxTokens !== undefined)
      body[responses ? 'max_output_tokens' : (model.tokenLimitField ?? 'max_tokens')] =
        model.maxTokens;
    const url =
      provider.baseUrl.replace(/\/+$/, '') + (responses ? '/responses' : '/chat/completions');
    const safeUrl = new URL(url);
    safeUrl.username = '';
    safeUrl.password = '';
    safeUrl.search = '';
    safeUrl.hash = '';
    const secrets: string[] = [];
    if (provider.apiKey) secrets.push(provider.apiKey);
    for (const header of provider.headers ?? []) {
      if (
        !header.enabled ||
        !(header.sensitive || /authorization|api.?key|token|secret|cookie/i.test(header.name))
      )
        continue;
      secrets.push(header.value);
      const auth = header.value.match(/^(?:Bearer|Token|Basic)\s+(.+)$/i);
      if (auth) {
        secrets.push(auth[1]);
        if (/^Basic\s/i.test(header.value)) {
          const decoded = Buffer.from(auth[1], 'base64').toString('utf8');
          secrets.push(decoded, ...decoded.split(':').filter(Boolean));
        }
      }
      if (/cookie/i.test(header.name))
        for (const item of header.value.split(';')) {
          const index = item.indexOf('=');
          if (index >= 0)
            secrets.push(
              item
                .slice(index + 1)
                .trim()
                .replace(/^"|"$/g, ''),
            );
        }
    }
    const credentials = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
    const scrub = (value: unknown): any =>
      typeof value === 'string'
        ? credentials.reduce((text, secret) => text.split(secret).join('[已隐藏]'), value)
        : Array.isArray(value)
          ? value.map(scrub)
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrub(entry)]))
            : value;
    let logId: string | undefined;
    try {
      logId = this.logs?.start(
        scrub({
          provider: provider.name ?? '',
          model: model.model,
          endpoint: safeUrl.toString(),
          context,
          request: structuredClone(body),
        }),
      );
    } catch {
      // 诊断日志失败不能阻止用户发起模型请求。
    }
    let response: Response | undefined;
    let reply: unknown;
    let httpStatus: number | undefined;
    const cancellationSignal = this.cancellation.getStore()?.signal;
    /** 把 SDK 抛出的请求错误换成面向用户的错误；取消优先。 */
    const requestFailure = (error: unknown): StudioError => {
      if (cancellationSignal?.aborted) return new StudioError('LLM_CANCELLED', '已取消编写。');
      if (error instanceof APIError && typeof error.status === 'number') {
        httpStatus = error.status;
        reply = error.error === undefined ? error.message : { error: error.error };
        const hasImageInput = messages.some(
          (message) =>
            Array.isArray(message.content) &&
            message.content.some((part) => part.type === 'image_url'),
        );
        return new StudioError(
          httpStatus === 401 || httpStatus === 403 ? 'AUTH_FAILED' : 'LLM_REQUEST_FAILED',
          hasImageInput && [400, 415, 422].includes(httpStatus)
            ? `模型服务拒绝了含图片的请求（HTTP ${httpStatus}），请确认所选模型支持图片输入，并在开发者控制台 Console 中查看服务端返回。`
            : `模型服务返回 HTTP ${httpStatus}，请核对认证、模型和参数。`,
        );
      }
      if (error instanceof StudioError) return error;
      return new StudioError(
        'LLM_CONNECTION_FAILED',
        '模型请求未完成，请检查服务地址与网络；不会自动重复提交。',
      );
    };
    try {
      assert(!cancellationSignal?.aborted, 'LLM_CANCELLED', '已取消编写。');
      const client = createOpenAiClient(provider);
      const timeoutMs = model.timeoutMs || 120000;
      const requestOptions = {
        timeout: timeoutMs,
        signal: cancellationSignal
          ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancellationSignal])
          : AbortSignal.timeout(timeoutMs),
      };
      let content: string | undefined;
      if (options.onText) {
        try {
          content = await this.streamText(client, body, responses, requestOptions, options.onText);
        } catch (error) {
          throw requestFailure(error);
        }
        assert(!cancellationSignal?.aborted, 'LLM_CANCELLED', '已取消编写。');
        if (content !== undefined) {
          httpStatus = 200;
          reply = { streamed: true, text: content };
        }
      }
      if (content === undefined) {
        try {
          // 资源方法负责协议与发送；原始响应保留网关的非标准 Content-Type 和日志内容。
          const plainBody = { ...body, stream: false };
          const request = responses
            ? client.responses.create(
                plainBody as unknown as ResponseCreateParamsNonStreaming,
                requestOptions,
              )
            : client.chat.completions.create(
                plainBody as unknown as ChatCompletionCreateParamsNonStreaming,
                requestOptions,
              );
          response = await request.asResponse();
          httpStatus = response.status;
        } catch (error) {
          throw requestFailure(error);
        }
        const raw = await response.text();
        assert(!cancellationSignal?.aborted, 'LLM_CANCELLED', '已取消编写。');
        try {
          reply = JSON.parse(raw);
        } catch {
          reply = raw;
        }
        let data: any;
        try {
          data = typeof reply === 'string' ? JSON.parse(reply) : reply;
        } catch {
          throw new StudioError('LLM_INVALID_RESPONSE', '模型服务没有返回有效的 JSON 响应。');
        }
        assertNotTruncated(data, responses ? 'responses' : 'chat-completions');
        content = readLlmText(data, responses ? 'responses' : 'chat-completions');
        if (typeof content === 'string' && content.trim()) options.onText?.(content.trim());
      }
      assert(
        typeof content === 'string' && content.trim(),
        'LLM_INVALID_RESPONSE',
        '模型未返回可用文字，请检查模型配置。',
      );
      if (logId)
        try {
          this.logs!.finish(logId, {
            status: 'succeeded',
            httpStatus,
            response: scrub(reply),
          });
        } catch {
          // 记录完成失败不能把已成功的请求变成需要重新提交的失败。
        }
      return content.trim();
    } catch (error) {
      const failure = cancellationSignal?.aborted
        ? new StudioError('LLM_CANCELLED', '已取消编写。')
        : error;
      if (logId)
        try {
          this.logs!.finish(logId, {
            status: cancellationSignal?.aborted ? 'interrupted' : 'failed',
            httpStatus,
            response: scrub(reply),
            error: scrub(failure instanceof Error ? failure.message : '请求失败'),
          });
        } catch {
          // 日志失败时继续向调用方保留原始模型错误。
        }
      throw failure;
    }
  }
}
