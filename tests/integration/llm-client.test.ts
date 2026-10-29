import { test, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import { LlmClient } from '../../src/features/authoring/llm-client';
test('compatible requests use configured headers and endpoint, with no silent retry', async () => {
  let count = 0,
    path = '',
    header = '',
    status = 200;
  const server = createServer((req, res) => {
    count++;
    path = req.url!;
    header = String(req.headers['x-tenant']);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        status === 200
          ? { choices: [{ message: { content: '一个故事' } }] }
          : { error: { message: 'rejected' } },
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  try {
    const client = new LlmClient();
    const provider: any = {
        baseUrl: `http://127.0.0.1:${port}/v1/`,
        apiKey: 'key',
        headers: [{ name: 'X-Tenant', value: 'studio', enabled: true }],
      },
      model: any = { model: 'chosen', timeoutMs: 1000 };
    expect(await client.generate(provider, model, [{ role: 'user', content: '想一个故事' }])).toBe(
      '一个故事',
    );
    expect(path).toBe('/v1/chat/completions');
    expect(header).toBe('studio');
    status = 401;
    await expect(client.generate(provider, model, [])).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    });
    expect(count).toBe(2);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('cancelling one request leaves another request running', async () => {
  const responses: import('node:http').ServerResponse[] = [];
  const server = createServer((_request, response) => responses.push(response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new LlmClient();
    const provider: any = {
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      apiKey: 'key',
      headers: [],
    };
    const model: any = { model: 'chosen', timeoutMs: 10000 };
    const first = client.withCancellation('first', () => client.generate(provider, model, []));
    const second = client.withCancellation('second', () => client.generate(provider, model, []));
    const rejected = expect(first).rejects.toMatchObject({ code: 'LLM_CANCELLED' });
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    expect(client.cancel('first')).toEqual({ cancelled: true });
    await rejected;
    responses[1].writeHead(200, { 'Content-Type': 'application/json' });
    responses[1].end(JSON.stringify({ choices: [{ message: { content: '完成' } }] }));
    await expect(second).resolves.toBe('完成');
    expect(client.cancel('first')).toEqual({ cancelled: false });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
