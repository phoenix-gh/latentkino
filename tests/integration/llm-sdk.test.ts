import { createServer, type RequestListener } from 'node:http';
import { expect, test } from 'vitest';
import { LlmClient, type LlmMessage } from '../../src/features/authoring/llm-client';
import type { ModelConfig, Provider } from '../../src/shared/domain';
import { CapturedLlmLogs } from '../helpers/llm-log';

function provider(baseUrl: string, apiType: Provider['apiType'] = 'chat-completions'): Provider {
  return {
    id: 'provider',
    name: '本地测试服务',
    apiType,
    baseUrl,
    apiKey: '',
    headers: [{ name: 'X-Tenant', value: 'studio', enabled: true }],
    enabled: true,
    models: [],
    revision: 1,
    createdAt: '',
    updatedAt: '',
  };
}

function model(changes: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'model',
    name: '测试模型',
    model: 'gateway/custom-text-model',
    timeoutMs: 1000,
    ...changes,
  };
}

async function withServer(handler: RequestListener, run: (baseUrl: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务未监听端口');
  try {
    await run(`http://127.0.0.1:${address.port}/v1/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  }
}

test.each(['chat-completions', 'responses'] as const)(
  'text generation uses the OpenAI SDK for %s and preserves gateway JSON without a JSON content type',
  async (apiType) => {
    const requests: { path: string; userAgent: string; tenant: string; body: unknown }[] = [];
    await withServer(
      async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        requests.push({
          path: request.url ?? '',
          userAgent: request.headers['user-agent'] ?? '',
          tenant: String(request.headers['x-tenant'] ?? ''),
          body: JSON.parse(Buffer.concat(chunks).toString()),
        });
        response.setHeader('Content-Type', 'text/plain');
        response.end(
          JSON.stringify(
            apiType === 'responses'
              ? {
                  status: 'completed',
                  output: [
                    {
                      type: 'message',
                      content: [{ type: 'output_text', text: '故事完成' }],
                    },
                  ],
                }
              : { choices: [{ message: { content: '故事完成' } }] },
          ),
        );
      },
      async (baseUrl) => {
        const selectedModel = model({
          maxTokens: 240,
          tokenLimitField: 'max_completion_tokens',
          temperature: 0.25,
        });
        const messages: LlmMessage[] = [{ role: 'user', content: '写一个简短故事' }];
        expect(
          await new LlmClient().generate(provider(baseUrl, apiType), selectedModel, messages),
        ).toBe('故事完成');
        expect(requests).toHaveLength(1);
        expect(requests[0].userAgent).toMatch(/^OpenAI\/JS /);
        expect(requests[0].tenant).toBe('studio');
        expect(requests[0].path).toBe(
          apiType === 'responses' ? '/v1/responses' : '/v1/chat/completions',
        );
        expect(requests[0].body).toEqual({
          model: selectedModel.model,
          stream: false,
          temperature: 0.25,
          ...(apiType === 'responses'
            ? {
                input: [
                  { role: 'user', content: [{ type: 'input_text', text: '写一个简短故事' }] },
                ],
                max_output_tokens: 240,
              }
            : { messages, max_completion_tokens: 240 }),
        });
      },
    );
  },
);

test('SDK HTTP failures stay readable and redacted without retrying rate limits or server errors', async () => {
  const requests: string[] = [];
  let httpStatus = 429;
  await withServer(
    async (request, response) => {
      request.resume();
      requests.push(request.headers['user-agent'] ?? '');
      response.writeHead(httpStatus, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({ error: { message: 'rejected PRIVATE_AUTH_VALUE', code: 'busy' } }),
      );
    },
    async (baseUrl) => {
      const logs = new CapturedLlmLogs();
      const client = new LlmClient(logs);
      const configuration = provider(baseUrl);
      configuration.apiKey = 'PRIVATE_AUTH_VALUE';
      for (const status of [429, 500]) {
        httpStatus = status;
        await expect(client.generate(configuration, model(), [])).rejects.toMatchObject({
          code: 'LLM_REQUEST_FAILED',
        });
        const entry = logs.get(logs.list().items[0].id);
        expect(entry.httpStatus).toBe(status);
        expect(entry.response).toMatchObject({
          error: { message: 'rejected [已隐藏]', code: 'busy' },
        });
        expect(JSON.stringify(entry)).not.toContain('PRIVATE_AUTH_VALUE');
      }
      expect(requests).toHaveLength(2);
      expect(requests.every((userAgent) => /^OpenAI\/JS /.test(userAgent))).toBe(true);
    },
  );
});

test('SDK timeouts and malformed JSON keep distinct errors without a second submission', async () => {
  const requests: string[] = [];
  await withServer(
    async (request, response) => {
      request.resume();
      requests.push(request.headers['user-agent'] ?? '');
      if (requests.length === 1) return;
      response.setHeader('Content-Type', 'application/json');
      response.end('not valid JSON');
    },
    async (baseUrl) => {
      const logs = new CapturedLlmLogs();
      const client = new LlmClient(logs);
      await expect(
        client.generate(provider(baseUrl), model({ timeoutMs: 60 }), []),
      ).rejects.toMatchObject({
        code: 'LLM_CONNECTION_FAILED',
      });
      await expect(client.generate(provider(baseUrl), model(), [])).rejects.toMatchObject({
        code: 'LLM_INVALID_RESPONSE',
      });
      expect(logs.get(logs.list().items[0].id)).toMatchObject({
        status: 'failed',
        httpStatus: 200,
        response: 'not valid JSON',
      });
      expect(requests).toHaveLength(2);
      expect(requests.every((userAgent) => /^OpenAI\/JS /.test(userAgent))).toBe(true);
    },
  );
});
