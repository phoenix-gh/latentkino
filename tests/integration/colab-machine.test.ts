import { afterEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { ColabService } from '../../src/features/cloud/colab-service';
import { authorizeColab } from '../../src/main/colab-auth';
import { createHash } from 'node:crypto';

afterEach(() => vi.unstubAllGlobals());
test.each([
  ['NO_RUNTIMES', '没有分配到运行时', 'COLAB_CAPACITY'],
  [
    'QUOTA_EXCEEDED_USAGE_TIME',
    'CreateAssignment: generic::resource_exhausted',
    'COLAB_OPERATION_FAILED',
  ],
])('开机按 Google 返回的具体原因判断是否等待重试：%s', async (reason, message, code) => {
  const db = openDatabase(':memory:');
  try {
    const service = new ColabService(db, new EncryptedSecretStore(db, Buffer.alloc(32)));
    service.connect({
      client_id: 'client',
      client_secret: 'test',
      sub: 'sub',
      email: 'test@example.org',
      refresh_token: 'refresh',
    });
    const spec = { variant: 'VARIANT_GPU', accelerator: 'G4', shape: 'SHAPE_STANDARD' };
    service.select(spec);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/token'))
          return Response.json({ access_token: 'test', expires_in: 3600 });
        if (url.endsWith('/runtimespecs'))
          return Response.json({ runtimeSpecs: [{ eligible: true, key: spec }] });
        return Response.json({
          name: 'operations/start',
          done: true,
          error: {
            code: 9,
            message,
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }],
          },
        });
      }),
    );
    await expect(service.update('start')).rejects.toMatchObject({
      code,
      message: expect.stringContaining(reason),
    });
    expect(service.state().phase).toBe('off');
  } finally {
    db.close();
  }
});
test.each([true, false])(
  'OAuth 回环校验 state、PKCE 和实际授予的 Colab 权限（授权 %s）',
  async (granted) => {
    const localFetch = globalThis.fetch;
    let challenge = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/token')) {
          const params = init.body as URLSearchParams;
          expect(params.get('code')).toBe('fixture-code');
          expect(
            createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),
          ).toBe(challenge);
          return Response.json({
            access_token: 'access',
            refresh_token: 'refresh',
            scope: granted
              ? 'openid email https://www.googleapis.com/auth/colaboratory'
              : 'openid email',
          });
        }
        return Response.json({ sub: 'id', email: 'fixture@example.org' });
      }),
    );
    const authorization = authorizeColab(
      { installed: { client_id: 'test.apps.googleusercontent.com', client_secret: 'test' } },
      async (href) => {
        const consent = new URL(href);
        challenge = consent.searchParams.get('code_challenge')!;
        const callback = new URL(consent.searchParams.get('redirect_uri')!);
        expect((await localFetch(callback)).status).toBe(400);
        callback.searchParams.set('state', consent.searchParams.get('state')!);
        callback.searchParams.set('code', 'fixture-code');
        expect((await localFetch(callback)).ok).toBe(true);
      },
    );
    if (granted) await expect(authorization).resolves.toMatchObject({ refresh_token: 'refresh' });
    else await expect(authorization).rejects.toMatchObject({ code: 'COLAB_PERMISSION_REQUIRED' });
  },
);
test('响应丢失后恢复同一台机器，核对异步开机并释放', async () => {
  const db = openDatabase(':memory:');
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    const spec = { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' };
    let initialRequest = '';
    const requests: string[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/token'))
        return Response.json({ access_token: 'access', expires_in: 3600 });
      if (url.endsWith('/runtimespecs'))
        return Response.json({
          runtimeSpecs: [
            { eligible: true, key: spec },
            { eligible: false, key: { ...spec, accelerator: 'A100' } },
          ],
        });
      if (init.method === 'POST') {
        if (!initialRequest) {
          initialRequest = url;
          throw Error('network');
        }
        expect(url).toBe(initialRequest);
        return Response.json({ name: 'operations/test' });
      }
      requests.push(url);
      return Response.json(
        url.includes('operations/') ? { name: 'operations/test', done: true } : {},
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    service.connect({
      client_id: 'client',
      client_secret: 'test',
      sub: 'sub',
      email: 'test@example.org',
      refresh_token: 'refresh',
    });
    expect(await service.specs()).toEqual([spec]);
    service.select(spec);
    await expect(service.update('start')).rejects.toThrow('network');
    expect(service.state().runtimeId).toMatch(/^mk-video-studio-t4-[0-9a-f]{8}$/);
    expect(new URL(initialRequest).searchParams.get('runtimeId')).toBe(service.state().runtimeId);
    const resumed = new ColabService(db, secrets);
    expect((await resumed.update('refresh')).phase).toBe('starting');
    expect(() => resumed.select(spec)).toThrow();
    expect((await resumed.update('refresh')).phase).toBe('running');
    expect((await resumed.update('stop')).phase).toBe('off');
    expect(requests.at(-1)).toContain(
      '/runtimes/' + new URL(initialRequest).searchParams.get('runtimeId') + '?allowMissing=true',
    );
    expect(resumed.state().spec).toEqual(spec);
  } finally {
    db.close();
  }
});
test('手动高级开机在 NO_RUNTIMES 后按 3 秒间隔重试并在异步开机完成后结束', async () => {
  vi.useFakeTimers();
  const db = openDatabase(':memory:');
  try {
    const service = new ColabService(db, new EncryptedSecretStore(db, Buffer.alloc(32)));
    const spec = { variant: 'VARIANT_GPU', accelerator: 'G4', shape: 'SHAPE_STANDARD' };
    let postCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/token'))
          return Response.json({ access_token: 'access', expires_in: 3600 });
        if (url.endsWith('/runtimespecs'))
          return Response.json({ runtimeSpecs: [{ eligible: true, key: spec }] });
        if (init?.method === 'POST') {
          postCount++;
          return Response.json({ name: `operations/attempt-${postCount}`, done: false });
        }
        if (url.includes('operations/attempt-1')) {
          return Response.json({
            name: 'operations/attempt-1',
            done: true,
            error: {
              code: 9,
              message: '没有分配到运行时',
              details: [
                { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'NO_RUNTIMES' },
              ],
            },
          });
        }
        return Response.json({ name: 'operations/attempt-2', done: true });
      }),
    );
    service.connect({
      client_id: 'client',
      client_secret: 'test',
      sub: 'sub',
      email: 'test@example.org',
      refresh_token: 'refresh',
    });
    service.select(spec);

    const started = service.startBootRetry();
    expect(started.bootRetry?.status).toBe('attempting');
    // 发起第 1 次开机（进入 starting），再经 2 秒轮询收到 NO_RUNTIMES，进入 3 秒等待。
    await vi.advanceTimersByTimeAsync(0);
    expect(postCount).toBe(1);
    expect(service.state().phase).toBe('starting');
    expect(service.state().bootRetry?.attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(service.state().phase).toBe('off');
    expect(service.state().bootRetry?.status).toBe('waiting');
    expect(service.state().bootRetry?.nextAttemptAt).toBeTruthy();

    // 3 秒后自动发起第 2 次开机，再经 2 秒轮询确认开机完成。
    await vi.advanceTimersByTimeAsync(3_000);
    expect(postCount).toBe(2);
    expect(service.state().phase).toBe('starting');
    expect(service.state().bootRetry?.attempts).toBe(2);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(service.state().phase).toBe('running');
    expect(service.state().bootRetry?.status).toBe('accepted');
    service.dispose();
  } finally {
    vi.useRealTimers();
    db.close();
  }
});
test('手动高级开机支持取消，且遇到配额等非容量错误时立即停止', async () => {
  vi.useFakeTimers();
  const db = openDatabase(':memory:');
  try {
    const service = new ColabService(db, new EncryptedSecretStore(db, Buffer.alloc(32)));
    const spec = { variant: 'VARIANT_GPU', accelerator: 'G4', shape: 'SHAPE_STANDARD' };
    let postCount = 0;
    let reason = 'NO_RUNTIMES';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/token'))
          return Response.json({ access_token: 'access', expires_in: 3600 });
        if (url.endsWith('/runtimespecs'))
          return Response.json({ runtimeSpecs: [{ eligible: true, key: spec }] });
        if (init?.method === 'POST') {
          postCount++;
          return Response.json({
            name: `operations/attempt-${postCount}`,
            done: true,
            error: {
              code: 9,
              message: 'allocation failed',
              details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }],
            },
          });
        }
        return Response.json({});
      }),
    );
    service.connect({
      client_id: 'client',
      client_secret: 'test',
      sub: 'sub',
      email: 'test@example.org',
      refresh_token: 'refresh',
    });
    service.select(spec);

    service.startBootRetry();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.state().bootRetry?.status).toBe('waiting');
    expect(postCount).toBe(1);

    // 取消后不再触发后续重试。
    const cancelled = service.cancelBootRetry();
    expect(cancelled.bootRetry?.status).toBe('cancelled');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(postCount).toBe(1);

    // 非容量错误应直接停止重试并记录错误。
    reason = 'QUOTA_EXCEEDED_USAGE_TIME';
    service.startBootRetry();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.state().bootRetry?.status).toBe('stopped');
    expect(service.state().bootRetry?.error).toContain('QUOTA_EXCEEDED_USAGE_TIME');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(postCount).toBe(2);
    service.dispose();
  } finally {
    vi.useRealTimers();
    db.close();
  }
});
