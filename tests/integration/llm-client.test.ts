import { test, expect } from 'vitest';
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
