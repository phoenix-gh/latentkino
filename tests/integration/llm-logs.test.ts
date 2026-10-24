import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { CapturedLlmLogs } from '../helpers/llm-log';
test('logs capture sent bodies, template provenance, pending/completed results and redact authentication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-log-'));
  let received: any;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received = JSON.parse(raw);
    await new Promise((r) => setTimeout(r, 70));
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [{ message: { content: 'reply AUTH_SECRET_TOKEN TENANT_SECRET COOKIE_SECRET' } }],
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const store = new CapturedLlmLogs(),
      client = new LlmClient(store),
      provider: any = {
        name: 'P',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
        apiKey: '',
        headers: [
          { name: 'Authorization', value: 'Bearer AUTH_SECRET_TOKEN', enabled: true },
          { name: 'Cookie', value: 'session=COOKIE_SECRET', enabled: true },
          { name: 'X-Tenant', value: 'TENANT_SECRET', enabled: true, sensitive: true },
        ],
      },
      model: any = { model: 'chosen', temperature: 0.2, maxTokens: 500, timeoutMs: 2000 },
      messages: any = [
        { role: 'system', content: 'saved H3 system' },
        { role: 'user', content: 'expanded task' },
      ],
      context = {
        stage: 'H3 提示词编写',
        mode: 'T2VA',
        template: { key: 'h3:T2VA', label: 'T2VA', revision: 3, customized: true },
      };
    const pending = client.generate(provider, model, messages, context);
    expect(store.list().items[0].status).toBe('pending');
    expect(await pending).toContain('reply');
    const row = store.get(store.list().items[0].id);
    expect(row).toMatchObject({
      status: 'succeeded',
      httpStatus: 200,
      context,
      request: { model: 'chosen', messages, temperature: 0.2, max_tokens: 500 },
    });
    expect(row.request).toEqual(received);
    expect(row.durationMs).toBeGreaterThan(0);
    expect(store.list().items[0]).not.toHaveProperty('request');
    const text = JSON.stringify(row);
    expect(text).not.toContain('AUTH_SECRET_TOKEN');
    expect(text).not.toContain('TENANT_SECRET');
    expect(text).not.toContain('COOKIE_SECRET');
    expect(text).not.toContain('Authorization');
    expect(text).toContain('已隐藏');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
test('HTTP failures and malformed model replies remain visible without retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-log-error-'));
  let calls = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    calls++;
    if (calls === 1) {
      res.statusCode = 429;
      res.end('{"error":"rate limit"}');
    } else res.end('not json');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const store = new CapturedLlmLogs(),
      client = new LlmClient(store),
      provider: any = {
        name: 'P',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        headers: [],
      },
      model: any = { model: 'm', timeoutMs: 1000 };
    await expect(
      client.generate(provider, model, [{ role: 'user', content: 'hello' }]),
    ).rejects.toMatchObject({ code: 'LLM_REQUEST_FAILED' });
    let row = store.get(store.list().items[0].id);
    expect(row).toMatchObject({
      status: 'failed',
      httpStatus: 429,
      response: { error: 'rate limit' },
    });
    await expect(
      client.generate(provider, model, [{ role: 'user', content: 'hello' }]),
    ).rejects.toMatchObject({ code: 'LLM_INVALID_RESPONSE' });
    expect(store.list().total).toBe(2);
    expect(store.list().items.every((r) => r.status === 'failed')).toBe(true);
    expect(calls).toBe(2);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
