import { createServer, type RequestListener } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { fetchAvailableModels } from '../../src/features/settings/model-discovery';

afterEach(() => {
  vi.unstubAllEnvs();
});

async function withGateway(handler: RequestListener, run: (baseUrl: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试网关未监听端口');
  try {
    await run(`http://127.0.0.1:${address.port}/gateway/v1`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  }
}

test('SDK model discovery uses draft gateway and explicit credentials without inheriting OpenAI environment', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'environment-key');
  vi.stubEnv('OPENAI_ADMIN_KEY', 'environment-admin-key');
  vi.stubEnv('OPENAI_ORG_ID', 'environment-organization');
  vi.stubEnv('OPENAI_PROJECT_ID', 'environment-project');
  vi.stubEnv('OPENAI_BASE_URL', 'http://127.0.0.1:1');
  let receivedHeaders: Headers | undefined;
  let receivedPath: string | undefined;
  await withGateway(
    (request, response) => {
      receivedHeaders = new Headers(request.headers as Record<string, string>);
      receivedPath = request.url;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] }));
    },
    async (baseUrl) => {
      expect(
        await fetchAvailableModels(baseUrl, 'configured-key', [
          { name: 'Authorization', value: 'Token custom-auth', enabled: true },
          { name: 'X-Tenant', value: 'studio', enabled: true },
          { name: 'X-Disabled', value: 'disabled-secret', enabled: false },
        ]),
      ).toEqual(['a', 'b']);
      expect(receivedPath).toBe('/gateway/v1/models');
      expect(receivedHeaders?.get('User-Agent')).toMatch(/^OpenAI\/JS /);
      expect(receivedHeaders?.get('Authorization')).toBe('Token custom-auth');
      expect(receivedHeaders?.get('X-Tenant')).toBe('studio');
      expect(receivedHeaders?.has('X-Disabled')).toBe(false);
      expect(receivedHeaders?.has('OpenAI-Organization')).toBe(false);
      expect(receivedHeaders?.has('OpenAI-Project')).toBe(false);
      expect([...receivedHeaders!.values()].join(' ')).not.toContain('environment-');
    },
  );
});

test('SDK supports a gateway without API key and does not send placeholder or environment credentials', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'environment-key');
  vi.stubEnv('OPENAI_ADMIN_KEY', 'environment-admin-key');
  let receivedHeaders: Headers | undefined;
  await withGateway(
    (request, response) => {
      receivedHeaders = new Headers(request.headers as Record<string, string>);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'local/image' }] }));
    },
    async (baseUrl) => {
      expect(await fetchAvailableModels(`${baseUrl}/`, '', [])).toEqual(['local/image']);
      expect(receivedHeaders?.has('Authorization')).toBe(false);
      expect(receivedHeaders?.has('api-key')).toBe(false);
      expect(receivedHeaders?.get('User-Agent')).toMatch(/^OpenAI\/JS /);
    },
  );
});

test('SDK model discovery keeps HTTP failure details and never retries or follows redirects', async () => {
  let requests = 0;
  let rejectWithRedirect = false;
  await withGateway(
    (request, response) => {
      requests++;
      if (rejectWithRedirect) {
        response.writeHead(302, { Location: '/redirect-target' });
        response.end();
        return;
      }
      response.writeHead(503, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: '暂时不可用' } }));
    },
    async (baseUrl) => {
      await expect(fetchAvailableModels(baseUrl, 'configured-key', [])).rejects.toThrow('HTTP 503');
      expect(requests).toBe(1);
      rejectWithRedirect = true;
      await expect(fetchAvailableModels(baseUrl, 'configured-key', [])).rejects.toMatchObject({
        code: 'MODEL_LIST_FAILED',
      });
      expect(requests).toBe(2);
    },
  );
});

test('SDK ignores environment custom headers while preserving configured authentication and overrides', async () => {
  vi.stubEnv(
    'OPENAI_CUSTOM_HEADERS',
    'Authorization: Bearer environment-secret\nX-Environment-Secret: environment-secret\nX-Tenant: environment-tenant',
  );
  let receivedHeaders: Headers | undefined;
  await withGateway(
    (request, response) => {
      receivedHeaders = new Headers(request.headers as Record<string, string>);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'configured-model' }] }));
    },
    async (baseUrl) => {
      expect(
        await fetchAvailableModels(baseUrl, 'configured-key', [
          { name: 'X-Tenant', value: 'configured-tenant', enabled: true },
        ]),
      ).toEqual(['configured-model']);
      expect(receivedHeaders?.get('Authorization')).toBe('Bearer configured-key');
      expect(receivedHeaders?.get('X-Tenant')).toBe('configured-tenant');
      expect(receivedHeaders?.has('X-Environment-Secret')).toBe(false);
      expect([...receivedHeaders!.values()].join(' ')).not.toContain('environment-secret');
      expect(process.env.OPENAI_CUSTOM_HEADERS).toContain('environment-secret');
    },
  );
});
