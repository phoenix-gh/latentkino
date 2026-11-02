import { expect, test } from 'vitest';
import { createServer, type RequestListener } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { OpenAiImageClient } from '../../src/features/jobs/openai-image-client';
import type { Provider } from '../../src/shared/domain';
import { ConsoleLlmLogger } from '../../src/features/logs/console';
import type { LlmLogEntry } from '../../src/shared/llm-log';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

function provider(baseUrl: string): Provider {
  return {
    id: 'image-provider',
    name: '图片服务',
    baseUrl,
    apiKey: 'private-image-key',
    headers: [{ name: 'X-Tenant', value: 'tenant', enabled: true }],
    enabled: true,
    models: [],
    revision: 1,
    createdAt: '',
    updatedAt: '',
  };
}

async function withImageServer(handler: RequestListener, run: (baseUrl: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('图片测试服务未监听端口');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  }
}

test('image generation posts only standard requested fields and limits valid candidates to four', async () => {
  let received: unknown;
  let receivedPath: string | undefined;
  let authorization: string | undefined;
  let tenant: string | string[] | undefined;
  let userAgent: string | undefined;
  await withImageServer(
    async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      received = JSON.parse(Buffer.concat(chunks).toString());
      receivedPath = request.url;
      authorization = request.headers.authorization;
      tenant = request.headers['x-tenant'];
      userAgent = request.headers['user-agent'];
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          data: [{ ignored: true }, ...Array.from({ length: 6 }, () => ({ b64_json: png }))],
        }),
      );
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(`${baseUrl}/v1/`));
      const items = await client.generate({
        model: 'image-model',
        prompt: '清晨街道',
        size: 'auto',
      });
      expect(receivedPath).toBe('/v1/images/generations');
      expect(received).toEqual({ model: 'image-model', prompt: '清晨街道', n: 1 });
      expect(authorization).toBe('Bearer private-image-key');
      expect(tenant).toBe('tenant');
      expect(userAgent).toMatch(/^OpenAI\/JS /);
      expect(items).toHaveLength(4);
      expect(items.every((item) => item.b64_json === png)).toBe(true);
    },
  );
});

test('reference images use ordered multipart image[] fields and preserve auth without a custom Content-Type', async () => {
  let receivedPath: string | undefined;
  let contentType: string | undefined;
  let authorization: string | undefined;
  let userAgent: string | undefined;
  let receivedFields: [string, string][] = [];
  let receivedFiles: { name: string; type: string; bytes: Buffer }[] = [];
  const firstPath = resolve('tests/fixtures/visuals/door.png');
  const secondPath = resolve('tests/fixtures/visuals/forest.png');
  await withImageServer(
    async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      receivedPath = request.url;
      contentType = request.headers['content-type'];
      authorization = request.headers.authorization;
      userAgent = request.headers['user-agent'];
      const body = new Request('http://image.test', {
        method: 'POST',
        headers: { 'Content-Type': contentType! },
        body: Buffer.concat(chunks),
      });
      const form = await body.formData();
      receivedFields = [...form.entries()].filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      );
      receivedFiles = await Promise.all(
        form.getAll('image[]').map(async (file) => {
          if (typeof file === 'string') throw Error('参考图没有以文件提交');
          return { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) };
        }),
      );
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    },
    async (baseUrl) => {
      const configuration = provider(baseUrl);
      configuration.headers.push({
        name: 'content-TYPE',
        value: 'application/json',
        enabled: true,
      });
      const client = new OpenAiImageClient(configuration);
      await client.generate({
        model: 'image-edit-model',
        prompt: '保留两张图片中的人物',
        size: '1536x1024',
        references: [
          { path: firstPath, mime: 'image/png' },
          { path: secondPath, mime: 'image/png' },
        ],
      });
      expect(receivedPath).toBe('/images/edits');
      expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(authorization).toBe('Bearer private-image-key');
      expect(userAgent).toMatch(/^OpenAI\/JS /);
      expect(receivedFields).toEqual([
        ['model', 'image-edit-model'],
        ['prompt', '保留两张图片中的人物'],
        ['n', '1'],
        ['size', '1536x1024'],
      ]);
      expect(receivedFiles.map((file) => file.name)).toEqual(['door.png', 'forest.png']);
      expect(receivedFiles.map((file) => file.type)).toEqual(['image/png', 'image/png']);
      expect(receivedFiles[0].bytes).toEqual(await readFile(firstPath));
      expect(receivedFiles[1].bytes).toEqual(await readFile(secondPath));
    },
  );
});

test('HTTP rejection is definitive while invalid JSON and disconnected requests remain uncertain without retries', async () => {
  let requests = 0;
  await withImageServer(
    (request, response) => {
      requests++;
      request.resume();
      if (requests === 1) {
        response.statusCode = 429;
        response.end('{"error":"rate limit"}');
      } else if (requests === 2) response.end('not-json');
      else request.socket.destroy();
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      const input = { model: 'image-model', prompt: '街道' };
      await expect(client.generate(input)).rejects.toMatchObject({ code: 'IMAGE_REJECTED' });
      await expect(client.generate(input)).rejects.toBeInstanceOf(SyntaxError);
      await expect(client.generate(input)).rejects.not.toHaveProperty('code', 'IMAGE_REJECTED');
      expect(requests).toBe(3);
    },
  );
});

test('HTTP image rejection preserves a readable upstream reason without exposing unrelated response fields', async () => {
  let requests = 0;
  await withImageServer(
    (request, response) => {
      requests++;
      request.resume();
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: {
            message: 'Unsupported image size. Use auto.',
            code: 'invalid_size',
            debug: { credential: 'unrelated-private-response-value' },
          },
        }),
      );
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      const failure = await client
        .generate({ model: 'image-model', prompt: '街道' })
        .catch((error: unknown) => error as Error & { code?: string });
      expect(failure).toMatchObject({ code: 'IMAGE_REJECTED' });
      expect((failure as Error).message).toContain('HTTP 400');
      expect((failure as Error).message).toContain('Unsupported image size. Use auto.');
      expect((failure as Error).message).toContain('invalid_size');
      expect((failure as Error).message).not.toContain('unrelated-private-response-value');
      expect(requests).toBe(1);
    },
  );
});

test('image rejection details redact configured credentials and remain bounded without retrying', async () => {
  const basicValue = Buffer.from('private-user:private-password').toString('base64');
  const credentialValues = [
    'private-image-key',
    'private-header-value',
    'private-bearer-token',
    basicValue,
    'private-user',
    'private-password',
    'cookie-secret',
    'quoted-session-secret',
  ];
  let requests = 0;
  await withImageServer(
    (request, response) => {
      requests++;
      request.resume();
      response.writeHead(503, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: {
            message: `Upstream rejected ${credentialValues.join(' / ')} ${'detail '.repeat(1000)}`,
            code: 'upstream_unavailable',
          },
        }),
      );
    },
    async (baseUrl) => {
      const configuration = provider(baseUrl);
      configuration.headers.push(
        { name: 'X-Private', value: 'private-header-value', enabled: true, sensitive: true },
        { name: 'Authorization', value: 'Bearer private-bearer-token', enabled: true },
        { name: 'X-Login', value: `Basic ${basicValue}`, enabled: true, sensitive: true },
        {
          name: 'Cookie',
          value: 'sid=cookie-secret; session="quoted-session-secret"',
          enabled: true,
        },
      );
      const client = new OpenAiImageClient(configuration);
      const failure = await client
        .generate({ model: 'image-model', prompt: '街道' })
        .catch((error: unknown) => error as Error & { code?: string });
      expect(failure).toMatchObject({ code: 'IMAGE_REJECTED' });
      const message = (failure as Error).message;
      expect(message).toContain('HTTP 503');
      expect(message).toContain('Upstream rejected');
      expect(message).toContain('[已隐藏]');
      for (const value of credentialValues) expect(message).not.toContain(value);
      expect(message.length).toBeLessThan(800);
      expect(requests).toBe(1);
    },
  );
});

test('upstream safety rejection explains the reason in Chinese and remains a definitive failure', async () => {
  let requests = 0;
  await withImageServer(
    (request, response) => {
      requests++;
      request.resume();
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: {
            message: 'Your request was rejected by the safety system. safety_violations=[sexual].',
            code: null,
            type: 'invalid_request_error',
          },
        }),
      );
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      const failure = await client
        .generate({ model: 'image-model', prompt: '街道' })
        .catch((error: unknown) => error as Error & { code?: string });
      expect(failure).toMatchObject({ code: 'IMAGE_REJECTED' });
      expect((failure as Error).message).toContain('HTTP 400');
      expect((failure as Error).message).toContain('图片服务的安全审核拒绝了本次请求');
      expect((failure as Error).message).toContain('请检查提示词或参考图');
      expect((failure as Error).message).toContain('safety_violations=[sexual]');
      expect(requests).toBe(1);
    },
  );
});

test('an image response must contain a usable URL or base64 candidate', async () => {
  await withImageServer(
    (request, response) => {
      request.resume();
      response.end(JSON.stringify({ data: [{ b64_json: '' }, { url: '' }, null] }));
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      await expect(client.generate({ model: 'image-model', prompt: '街道' })).rejects.toMatchObject(
        {
          code: 'NO_IMAGE',
        },
      );
    },
  );
});

test('downloads never forward provider credentials and decode PNG, JPEG and WebP by their bytes', async () => {
  let authorization: string | undefined;
  let tenant: string | string[] | undefined;
  await withImageServer(
    (request, response) => {
      authorization = request.headers.authorization;
      tenant = request.headers['x-tenant'];
      response.end(Buffer.from(png, 'base64'));
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      expect(await client.download({ url: `${baseUrl}/picture` })).toEqual({
        bytes: Buffer.from(png, 'base64'),
        extension: '.png',
      });
      expect(authorization).toBeUndefined();
      expect(tenant).toBeUndefined();
      expect(
        (await client.download({ b64_json: Buffer.from([255, 216, 255]).toString('base64') }))
          .extension,
      ).toBe('.jpg');
      expect(
        (await client.download({ b64_json: Buffer.from('RIFF1234WEBP').toString('base64') }))
          .extension,
      ).toBe('.webp');
    },
  );
});

test('downloads reject redirects, credential URLs, excessive content lengths and unsupported bytes', async () => {
  let redirectedRequests = 0;
  await withImageServer(
    (request, response) => {
      if (request.url === '/redirect') {
        response.statusCode = 302;
        response.setHeader('Location', '/picture');
      } else if (request.url === '/large') response.setHeader('Content-Length', '64000000');
      else redirectedRequests++;
      response.end();
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      await expect(client.download({ url: `${baseUrl}/redirect` })).rejects.toThrow();
      expect(redirectedRequests).toBe(0);
      await expect(
        client.download({ url: baseUrl.replace('http://', 'http://user:secret@') }),
      ).rejects.toMatchObject({ code: 'INVALID_IMAGE_URL' });
      await expect(client.download({ url: `${baseUrl}/large` })).rejects.toMatchObject({
        code: 'IMAGE_TOO_LARGE',
      });
      await expect(
        client.download({ b64_json: Buffer.from('not-image').toString('base64') }),
      ).rejects.toMatchObject({ code: 'INVALID_IMAGE' });
    },
  );
});

test('caller cancellation stops an in-flight generation without resubmitting it', async () => {
  let requests = 0;
  const controller = new AbortController();
  await withImageServer(
    (request) => {
      requests++;
      request.resume();
      controller.abort();
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      await expect(
        client.generate({ model: 'image-model', prompt: '街道', signal: controller.signal }),
      ).rejects.toThrow();
      expect(requests).toBe(1);
    },
  );
});

test('image requests time out while reading the response body without resubmitting', async () => {
  let requests = 0;
  await withImageServer(
    (request, response) => {
      requests++;
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{"data":[');
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      await expect(
        client.generate({ model: 'image-model', prompt: '街道', timeoutMs: 100 }),
      ).rejects.not.toHaveProperty('code', 'IMAGE_REJECTED');
      expect(requests).toBe(1);
    },
  );
});

test('image requests do not follow a redirect or submit to its destination', async () => {
  let originalRequests = 0;
  let redirectedRequests = 0;
  await withImageServer(
    (request, response) => {
      request.resume();
      if (request.url === '/images/generations') {
        originalRequests++;
        response.writeHead(307, { Location: '/redirected' });
      } else {
        redirectedRequests++;
        response.setHeader('Content-Type', 'application/json');
      }
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(baseUrl));
      await expect(client.generate({ model: 'image-model', prompt: '街道' })).rejects.toThrow();
      expect(originalRequests).toBe(1);
      expect(redirectedRequests).toBe(0);
    },
  );
});

/** 记录日志事件的内存记录器，结构与控制台输出用的 ConsoleLlmLogger 相同。 */
function memoryLogger() {
  const entries: LlmLogEntry[] = [];
  return { entries, logger: new ConsoleLlmLogger((entry) => entries.push(entry)) };
}

test('图片请求写出开始与结束两条日志，提示词可读，日志中不含图片 base64', async () => {
  const { entries, logger } = memoryLogger();
  await withImageServer(
    async (_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(`${baseUrl}/v1`), logger);
      await client.generate({
        model: 'image-model',
        prompt: '角色参考图，纯白背景',
        size: '1024x1536',
        references: [{ path: resolve('tests/fixtures/visuals/door.png'), mime: 'image/png' }],
        logContext: { stage: '图片生成 · 栗栗', projectName: '测试项目' },
      });
    },
  );
  expect(entries.map((entry) => entry.status)).toEqual(['pending', 'succeeded']);
  const finished = entries[1];
  expect(finished.model).toBe('image-model');
  expect(finished.provider).toBe('图片服务');
  expect(finished.endpoint).toMatch(/\/v1\/images\/edits$/);
  expect(finished.context).toEqual({ stage: '图片生成 · 栗栗', projectName: '测试项目' });
  expect(finished.request).toMatchObject({
    model: 'image-model',
    input: '角色参考图，纯白背景',
    size: '1024x1536',
    references: ['door.png'],
  });
  expect(finished.response).toEqual({ images: 1, formats: ['b64_json'] });
  expect(JSON.stringify(entries)).not.toContain(png);
  expect(JSON.stringify(entries)).not.toContain('private-image-key');
});

test('图片服务拒绝请求时日志记为失败并带上 HTTP 状态', async () => {
  const { entries, logger } = memoryLogger();
  await withImageServer(
    (_request, response) => {
      response.statusCode = 400;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ error: { message: '尺寸不支持' } }));
    },
    async (baseUrl) => {
      const client = new OpenAiImageClient(provider(`${baseUrl}/v1`), logger);
      await expect(
        client.generate({ model: 'image-model', prompt: '清晨街道', size: '1024x1024' }),
      ).rejects.toMatchObject({ code: 'IMAGE_REJECTED' });
    },
  );
  expect(entries.map((entry) => entry.status)).toEqual(['pending', 'failed']);
  expect(entries[1].endpoint).toMatch(/\/v1\/images\/generations$/);
  expect(entries[1].httpStatus).toBe(400);
  expect(entries[1].error).toContain('尺寸不支持');
});
