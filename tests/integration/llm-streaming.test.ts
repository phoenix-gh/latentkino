import { test, expect, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { LlmClient } from '../../src/features/authoring/llm-client';

type Handler = (request: IncomingMessage, body: any, response: ServerResponse) => void;

/** 本地模拟模型服务：每个请求读完请求体后交给 handler。 */
async function withServer(handler: Handler, run: (baseUrl: string) => Promise<void>) {
  const server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => (raw += chunk));
    request.on('end', () => handler(request, JSON.parse(raw || '{}'), response));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as any).port}/v1`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function sse(response: ServerResponse) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  return (data: unknown) => response.write(`data: ${JSON.stringify(data)}\n\n`);
}

const chatChunk = (content: string) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'm',
  choices: [{ index: 0, delta: { content }, finish_reason: null }],
});

const model: any = { model: 'chosen', timeoutMs: 5000 };

test('Chat Completions 流式请求逐段回调累积文字，返回完整结果', () =>
  withServer(
    (_request, body, response) => {
      expect(body.stream).toBe(true);
      const send = sse(response);
      send(chatChunk('从前'));
      setTimeout(() => {
        send(chatChunk('有座山'));
        response.end('data: [DONE]\n\n');
      }, 30);
    },
    async (baseUrl) => {
      const client = new LlmClient();
      const seen: string[] = [];
      const text = await client.generate(
        { baseUrl, apiKey: 'k', headers: [] } as any,
        model,
        [{ role: 'user', content: '写' }],
        {},
        { onText: (partial) => seen.push(partial) },
      );
      expect(text).toBe('从前有座山');
      expect(seen[0]).toBe('从前');
      expect(seen.at(-1)).toBe('从前有座山');
    },
  ));

test('Responses 流式请求读取 output_text 增量', () =>
  withServer(
    (request, body, response) => {
      expect(request.url).toBe('/v1/responses');
      expect(body.stream).toBe(true);
      const send = sse(response);
      send({ type: 'response.output_text.delta', delta: 'Hello ', item_id: 'i', output_index: 0 });
      send({ type: 'response.output_text.delta', delta: 'Lily', item_id: 'i', output_index: 0 });
      send({ type: 'response.completed', response: { status: 'completed' } });
      response.end();
    },
    async (baseUrl) => {
      const client = new LlmClient();
      const seen: string[] = [];
      const text = await client.generate(
        { baseUrl, apiKey: 'k', headers: [], apiType: 'responses' } as any,
        model,
        [{ role: 'user', content: '写' }],
        {},
        { onText: (partial) => seen.push(partial) },
      );
      expect(text).toBe('Hello Lily');
      expect(seen.at(-1)).toBe('Hello Lily');
    },
  ));

test('服务拒绝流式请求（400）时改用普通请求重发一次', async () => {
  const streams: boolean[] = [];
  await withServer(
    (_request, body, response) => {
      streams.push(!!body.stream);
      if (body.stream) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'stream not supported' } }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '完整剧本' } }] }));
    },
    async (baseUrl) => {
      const client = new LlmClient();
      const seen: string[] = [];
      const text = await client.generate(
        { baseUrl, apiKey: 'k', headers: [] } as any,
        model,
        [{ role: 'user', content: '写' }],
        {},
        { onText: (partial) => seen.push(partial) },
      );
      expect(text).toBe('完整剧本');
      expect(seen).toEqual(['完整剧本']);
    },
  );
  expect(streams).toEqual([true, false]);
});

test('网关忽略 stream 直接返回普通 JSON 时照常读取，不重发', async () => {
  let count = 0;
  await withServer(
    (_request, _body, response) => {
      count++;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '整段返回' } }] }));
    },
    async (baseUrl) => {
      const client = new LlmClient();
      const seen: string[] = [];
      const text = await client.generate(
        { baseUrl, apiKey: 'k', headers: [] } as any,
        model,
        [{ role: 'user', content: '写' }],
        {},
        { onText: (partial) => seen.push(partial) },
      );
      expect(text).toBe('整段返回');
      expect(seen).toEqual(['整段返回']);
    },
  );
  expect(count).toBe(1);
});

test('流式请求遇到其他错误不重发', async () => {
  let count = 0;
  await withServer(
    (_request, _body, response) => {
      count++;
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'boom' } }));
    },
    async (baseUrl) => {
      const client = new LlmClient();
      await expect(
        client.generate(
          { baseUrl, apiKey: 'k', headers: [] } as any,
          model,
          [{ role: 'user', content: '写' }],
          {},
          { onText: () => {} },
        ),
      ).rejects.toMatchObject({ code: 'LLM_REQUEST_FAILED' });
    },
  );
  expect(count).toBe(1);
});

test('流式输出中途取消，请求以已取消结束', () =>
  withServer(
    (_request, _body, response) => {
      sse(response)(chatChunk('写到一半'));
      // 不结束响应，等待客户端取消。
    },
    async (baseUrl) => {
      const client = new LlmClient();
      const seen: string[] = [];
      const pending = client.withCancellation('script', () =>
        client.generate(
          { baseUrl, apiKey: 'k', headers: [] } as any,
          model,
          [{ role: 'user', content: '写' }],
          {},
          { onText: (partial) => seen.push(partial) },
        ),
      );
      const rejected = expect(pending).rejects.toMatchObject({ code: 'LLM_CANCELLED' });
      await vi.waitFor(() => expect(seen).toEqual(['写到一半']));
      expect(client.cancel('script')).toEqual({ cancelled: true });
      await rejected;
    },
  ));
