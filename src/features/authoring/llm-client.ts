import { readLlmText } from '../../shared/llm-protocol';
import { assert, StudioError, type Provider, type ModelConfig } from '../../shared/domain';
import type { LlmLogger } from '../logs/console';
import type { LlmLogContext } from '../../shared/llm-log';
import { buildHeaders } from '../settings/headers';
export type LlmContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmContentPart[];
}
export class LlmClient {
  constructor(private logs?: LlmLogger) {}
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
        provider.baseUrl.replace(/\/+$/, '') + (responses ? '/responses' : '/chat/completions'),
      safeUrl = new URL(url);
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
      /* Diagnostic logging must not block generation. */
    }
    let response: Response | undefined, reply: unknown;
    try {
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: buildHeaders(
            {
              'Content-Type': 'application/json',
              ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
            },
            provider.headers,
          ),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(model.timeoutMs || 120000),
        });
      } catch {
        throw new StudioError(
          'LLM_CONNECTION_FAILED',
          '模型请求未完成，请检查服务地址与网络；不会自动重复提交。',
        );
      }
      const raw = await response.text();
      try {
        reply = JSON.parse(raw);
      } catch {
        reply = raw;
      }
      if (!response.ok)
        throw new StudioError(
          response.status === 401 || response.status === 403 ? 'AUTH_FAILED' : 'LLM_REQUEST_FAILED',
          messages.some(
            (m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'),
          ) && [400, 415, 422].includes(response.status)
            ? `模型服务拒绝了含图片的请求（HTTP ${response.status}），请确认所选模型支持图片输入，并在开发者控制台 Console 中查看服务端返回。`
            : `模型服务返回 HTTP ${response.status}，请核对认证、模型和参数。`,
        );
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
            httpStatus: response.status,
            response: scrub(reply),
          });
        } catch {
          /* Logging completion must not turn a successful model call into a retry. */
        }
      return content.trim();
    } catch (error) {
      if (logId)
        try {
          this.logs!.finish(logId, {
            status: 'failed',
            httpStatus: response?.status,
            response: scrub(reply),
            error: scrub(error instanceof Error ? error.message : '请求失败'),
          });
        } catch {
          /* Preserve the original model error. */
        }
      throw error;
    }
  }
}
