import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { createRouter } from '../../src/runner/router';

test.each([
  { name: 'service default', options: {}, expected: {} },
  { name: 'configured max_tokens', options: { maxTokens: 256 }, expected: { max_tokens: 256 } },
  {
    name: 'configured max_completion_tokens',
    options: { maxTokens: 512, tokenLimitField: 'max_completion_tokens' as const },
    expected: { max_completion_tokens: 512 },
  },
])(
  'connection test gives reasoning models their $name token budget',
  async ({ options, expected }) => {
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(body);
      const truncated = (body.max_tokens ?? body.max_completion_tokens ?? 1024) < 18;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: truncated ? '' : 'OK.',
                reasoning_content: 'Preparing the answer.',
              },
              finish_reason: truncated ? 'length' : 'stop',
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const root = mkdtempSync(join(tmpdir(), 'mk-connection-')),
      db = openDatabase(join(root, 'studio.sqlite'));
    const router = createRouter(db, root, Buffer.alloc(32, 1), () => {});
    try {
      const provider = router.settings.saveProvider({
        name: 'Reasoning provider',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
        apiKey: 'test-key',
        headers: [],
        enabled: true,
        models: [
          { id: 'reasoner', name: 'Reasoner', model: 'reasoner', timeoutMs: 1000, ...options },
        ],
      });
      await expect(
        router.routes.settings.testModel({ providerId: provider.id, modelId: 'reasoner' }),
      ).resolves.toEqual({ connected: true });
      expect(requests).toHaveLength(1);
      expect(requests[0].max_tokens).toBe((expected as any).max_tokens);
      expect(requests[0].max_completion_tokens).toBe((expected as any).max_completion_tokens);
    } finally {
      router.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
