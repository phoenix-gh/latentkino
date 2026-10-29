import { APIError } from 'openai';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import type { ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses';
import { readLlmText } from '../../shared/llm-protocol';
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
  async generate(
    provider: Provider,
    model: ModelConfig,
    messages: LlmMessage[],
    context: LlmLogContext = {},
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
      stream: false,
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
    try {
      assert(!cancellationSignal?.aborted, 'LLM_CANCELLED', '已取消编写。');
      try {
        const client = createOpenAiClient(provider);
        const timeoutMs = model.timeoutMs || 120000;
        const requestOptions = {
          timeout: timeoutMs,
          signal: cancellationSignal
            ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancellationSignal])
            : AbortSignal.timeout(timeoutMs),
        };
        // 资源方法负责协议与发送；原始响应保留网关的非标准 Content-Type 和日志内容。
        const request = responses
          ? client.responses.create(
              body as unknown as ResponseCreateParamsNonStreaming,
              requestOptions,
            )
          : client.chat.completions.create(
              body as unknown as ChatCompletionCreateParamsNonStreaming,
              requestOptions,
            );
        response = await request.asResponse();
        httpStatus = response.status;
      } catch (error) {
        if (cancellationSignal?.aborted) throw new StudioError('LLM_CANCELLED', '已取消编写。');
        if (error instanceof APIError && typeof error.status === 'number') {
          httpStatus = error.status;
          reply = error.error === undefined ? error.message : { error: error.error };
          const hasImageInput = messages.some(
            (message) =>
              Array.isArray(message.content) &&
              message.content.some((part) => part.type === 'image_url'),
          );
          throw new StudioError(
            httpStatus === 401 || httpStatus === 403 ? 'AUTH_FAILED' : 'LLM_REQUEST_FAILED',
            hasImageInput && [400, 415, 422].includes(httpStatus)
              ? `模型服务拒绝了含图片的请求（HTTP ${httpStatus}），请确认所选模型支持图片输入，并在开发者控制台 Console 中查看服务端返回。`
              : `模型服务返回 HTTP ${httpStatus}，请核对认证、模型和参数。`,
          );
        }
        throw new StudioError(
          'LLM_CONNECTION_FAILED',
          '模型请求未完成，请检查服务地址与网络；不会自动重复提交。',
        );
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
      const content = readLlmText(data, responses ? 'responses' : 'chat-completions');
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
