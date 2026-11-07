import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { XiangongClient } from '../../src/features/cloud/xiangong-client';
import { CloudService } from '../../src/features/cloud/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job } from '../../src/shared/domain';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('cloud startup, task submission and shutdown respect asynchronous state and isolate credentials', async () =>
  withContinuousFixture(async (f) => {
    let state = 'shutdown',
      ready = false,
      boots = 0,
      stops = 0,
      posts = 0,
      remoteBusy = false,
      finished = false,
      downloadFail = true;
    const server = createServer((req, res) => {
      const path = req.url!;
      res.setHeader('Content-Type', 'application/json');
      if (path.startsWith('/open/')) {
        expect(req.headers.authorization).toBe('Bearer secret-cloud');
        const instance = {
          id: 'instance-1',
          name: 'GPU 1',
          status: state,
          gpu_model: '4090',
          web_url: 'https://comfy.example.test',
          password: 'private-password',
          jupyter_token: 'private-jupyter',
        };
        if (path === '/open/instances')
          return void res.end(JSON.stringify({ code: 0, success: true, list: [instance] }));
        if (path === '/open/instance/instance-1')
          return void res.end(JSON.stringify({ code: 0, success: true, ...instance }));
        req.resume();
        if (path.endsWith('/boot')) {
          boots++;
          state = 'booting';
        } else {
          stops++;
          state = 'shutting_down';
        }
        return void res.end(JSON.stringify({ code: 0, success: true }));
      }
      expect(req.headers.authorization ?? '').not.toContain('secret-cloud');
      if (path === '/system_stats') {
        res.statusCode = ready ? 200 : 503;
        return void res.end(JSON.stringify({ system: {} }));
      }
      if (path === '/object_info') {
        res.statusCode = ready ? 200 : 503;
        return void res.end(JSON.stringify({ SaveVideo: {} }));
      }
      if (path === '/queue')
        return void res.end(
          JSON.stringify({ queue_running: remoteBusy ? [[1, 'external']] : [], queue_pending: [] }),
        );
      if (path === '/prompt') {
        posts++;
        req.resume();
        return void res.end(JSON.stringify({ prompt_id: 'remote-1' }));
      }
      if (path === '/history/remote-1')
        return void res.end(
          JSON.stringify(
            finished
              ? {
                  'remote-1': {
                    status: { completed: true },
                    outputs: { '1': { images: [{ filename: 'forest.png' }] } },
                  },
                }
              : {},
          ),
        );
      if (path.startsWith('/view?')) {
        res.statusCode = downloadFail ? 503 : 200;
        return void res.end(
          downloadFail ? '{}' : readFileSync(resolve('tests/fixtures/visuals/forest.png')),
        );
      }
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const secrets = new EncryptedSecretStore(f.db, Buffer.alloc(32, 9)),
        settings = new SettingsService(f.db, f.root, secrets),
        cloud = new CloudService(
          f.db,
          settings,
          secrets,
          () => {},
          (token) => new XiangongClient(token, url),
        );
      const account = await cloud.savePlatformSettings({ name: '仙宫云', token: 'secret-cloud' });
      expect(JSON.stringify(cloud.list())).not.toContain('secret-cloud');
      expect(JSON.stringify(f.db.list('cloud_account'))).not.toContain('secret-cloud');
      const instances = await cloud.instances(account.id);
      expect(instances[0].name).toBe('GPU 1');
      expect(instances[0]).toMatchObject({
        gpuModel: '4090',
        webUrl: 'https://comfy.example.test',
      });
      expect(JSON.stringify(instances)).not.toContain('private-');
      const service = await cloud.connect({
        accountId: account.id,
        instanceId: 'instance-1',
        name: '云 ComfyUI',
        baseUrl: url,
        headers: [],
        autoShutdown: false,
      });
      const workflow = f.db.put('workflow', 'wf', {
        name: 'video',
        serviceId: service.id,
        outputType: 'image',
        enabled: true,
        modes: ['T2VA'],
        template: { '1': { class_type: 'MissingNode', inputs: {} } },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
      }).data;
      const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}, cloud),
        job = jobs.trial({
          projectId: f.project.id,
          workflowId: workflow.id,
          parameters: { prompt: 'hello' },
        });
      await jobs.tick();
      expect(boots).toBe(1);
      expect(posts).toBe(0);
      expect(f.db.require<Job>('job', job.id).status).toBe('waiting_instance');
      await jobs.tick();
      expect(boots).toBe(1);
      state = 'running';
      await cloud.refresh(service.id);
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id).status).toBe('waiting_service');
      ready = true;
      await cloud.refresh(service.id);
      await jobs.tick();
      expect(posts).toBe(1);
      expect(f.db.require<Job>('job', job.id).status).toBe('queued');
      await cloud.scheduleShutdown(service.id, true);
      await cloud.afterTick();
      expect(stops).toBe(0);
      finished = true;
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id).status).toBe('unknown');
      expect(stops).toBe(0);
      downloadFail = false;
      remoteBusy = true;
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id).status).toBe('succeeded');
      expect(f.db.require<Job>('job', job.id).resultIds).toHaveLength(1);
      await cloud.afterTick();
      expect(stops).toBe(0);
      expect(posts).toBe(1);
      remoteBusy = false;
      await cloud.afterTick();
      expect(stops).toBe(1);
      await cloud.afterTick();
      expect(stops).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('lost power command response is persisted and never replayed on restart', async () =>
  withContinuousFixture(async (f) => {
    let posts = 0;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        posts++;
        req.resume();
        req.socket.destroy();
        return;
      }
      res.end(JSON.stringify({ code: 0, success: true, id: 'i', name: 'GPU', status: 'shutdown' }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        secrets = new EncryptedSecretStore(f.db, Buffer.alloc(32, 2)),
        settings = new SettingsService(f.db, f.root, secrets),
        make = () =>
          new CloudService(
            f.db,
            settings,
            secrets,
            () => {},
            (t) => new XiangongClient(t, url),
          );
      let cloud = make();
      const a = await cloud.savePlatformSettings({ name: 'A', token: 'secret' }),
        s = await cloud.connect({
          accountId: a.id,
          instanceId: 'i',
          name: 'C',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        });
      await expect(cloud.boot(s.id)).rejects.toThrow();
      cloud = make();
      await cloud.prepare(s.id);
      await cloud.prepare(s.id);
      expect(posts).toBe(1);
      expect(JSON.stringify(cloud.list())).toContain('uncertain');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('shared instances check every local job and remote queue, and a lost shutdown is not repeated', async () =>
  withContinuousFixture(async (f) => {
    let stops = 0,
      queueValid = false,
      queueHook: (() => void) | undefined;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        stops++;
        req.resume();
        req.socket.destroy();
        return;
      }
      if (req.url === '/queue') {
        queueHook?.();
        queueHook = undefined;
        res.end(
          JSON.stringify(
            queueValid ? { queue_running: [], queue_pending: [] } : { unavailable: true },
          ),
        );
        return;
      }
      res.end(
        JSON.stringify({
          code: 0,
          success: true,
          id: 'shared',
          name: 'Shared GPU',
          status: 'running',
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        secrets = new EncryptedSecretStore(f.db, Buffer.alloc(32, 3)),
        settings = new SettingsService(f.db, f.root, secrets),
        make = () =>
          new CloudService(
            f.db,
            settings,
            secrets,
            () => {},
            (t) => new XiangongClient(t, url),
          );
      let cloud = make();
      const a = await cloud.savePlatformSettings({ name: 'A', token: 'secret' }),
        one = await cloud.connect({
          accountId: a.id,
          instanceId: 'shared',
          name: 'one',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        }),
        two = await cloud.connect({
          accountId: a.id,
          instanceId: 'shared',
          name: 'two',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        });
      const insert = (status: string) =>
        f.db.put('job', 'shared-job', {
          status,
          projectId: f.project.id,
          snapshot: { serviceId: two.id },
          resultIds: [],
        });
      insert('unknown');
      await expect(cloud.shutdown(one.id)).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      expect(stops).toBe(0);
      insert('succeeded');
      await expect(cloud.shutdown(one.id)).rejects.toMatchObject({ code: 'CLOUD_QUEUE_UNKNOWN' });
      expect(stops).toBe(0);
      queueValid = true;
      queueHook = () => insert('created');
      await expect(cloud.shutdown(one.id)).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      expect(stops).toBe(0);
      insert('succeeded');
      await cloud.scheduleShutdown(one.id, true);
      await cloud.afterTick();
      expect(stops).toBe(1);
      cloud = make();
      await cloud.afterTick();
      expect(stops).toBe(1);
      expect(cloud.exitNotice().pending).toBe(1);
      expect(() => settings.generationServiceId(two.id)).toThrow(
        expect.objectContaining({ code: 'CLOUD_STOPPING' }),
      );
      await expect(cloud.shutdown(two.id)).rejects.toMatchObject({ code: 'CLOUD_COMMAND_PENDING' });
      expect(stops).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('rejected cloud commands remain rejected and credentials are not surfaced in messages', async () => {
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ code: 1001, success: false, msg: 'secret-token should not escape' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const client = new XiangongClient(
      'secret-token',
      `http://127.0.0.1:${(server.address() as any).port}`,
    );
    await expect(client.boot('i')).rejects.toMatchObject({ code: 'CLOUD_REJECTED' });
    await expect(client.list()).rejects.not.toThrow('secret-token');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('account aliases share instance locks; cancelling shutdown during queue inspection prevents the command', async () =>
  withContinuousFixture(async (f) => {
    let stops = 0,
      onQueue: (() => void) | undefined;
    const server = createServer((req, res) => {
      if (req.url === '/queue') {
        onQueue?.();
        onQueue = undefined;
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      if (req.method === 'POST') {
        stops++;
        req.resume();
        res.end(JSON.stringify({ code: 0, success: true }));
        return;
      }
      res.end(
        JSON.stringify({
          code: 0,
          success: true,
          id: 'physical-gpu',
          name: 'GPU',
          status: 'running',
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 7)),
        settings = new SettingsService(f.db, f.root, vault),
        cloud = new CloudService(
          f.db,
          settings,
          vault,
          () => {},
          (t) => new XiangongClient(t, url),
        ),
        a = await cloud.savePlatformSettings({ name: 'A', token: 'same' }),
        b = (() => {
          const alias = f.db.put('cloud_account', 'legacy-alias', {
            provider: 'xiangong' as const,
            name: 'B',
            hasToken: true,
          }).data;
          vault.set(`cloud:${alias.id}:token`, 'same');
          return alias;
        })(),
        one = await cloud.connect({
          accountId: a.id,
          instanceId: 'physical-gpu',
          name: 'one',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        }),
        two = await cloud.connect({
          accountId: b.id,
          instanceId: 'physical-gpu',
          name: 'two',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        });
      f.db.put('job', 'alias-job', { status: 'uploading', snapshot: { serviceId: two.id } });
      await expect(cloud.shutdown(one.id)).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      expect(stops).toBe(0);
      f.db.put('job', 'alias-job', { status: 'succeeded', snapshot: { serviceId: two.id } });
      await cloud.scheduleShutdown(one.id, true);
      let cancel: Promise<unknown> | undefined;
      onQueue = () => {
        cancel = cloud.scheduleShutdown(one.id, false);
      };
      await cloud.afterTick();
      await cancel;
      expect(stops).toBe(0);
      expect(cloud.exitNotice().pending).toBe(0);
      f.db.put('comfy_service', two.id, { ...two, enabled: false }, two.revision);
      await cloud.shutdown(one.id);
      expect(stops).toBe(1);
      expect(cloud.exitNotice().pending).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('shutdown status alone cannot acknowledge an uncertain GPU release or trigger another release', async () =>
  withContinuousFixture(async (f) => {
    let stops = 0,
      released = false;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        stops++;
        req.resume();
        req.socket.destroy();
        return;
      }
      res.end(
        JSON.stringify({
          code: 0,
          success: true,
          id: 'stopped',
          name: 'Stopped',
          status: 'shutdown',
          retain: released,
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 8)),
        settings = new SettingsService(f.db, f.root, vault),
        cloud = new CloudService(
          f.db,
          settings,
          vault,
          () => {},
          (t) => new XiangongClient(t, url),
        ),
        a = await cloud.savePlatformSettings({ name: 'A', token: 'secret' }),
        s = await cloud.connect({
          accountId: a.id,
          instanceId: 'stopped',
          name: 'stopped',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        });
      await cloud.scheduleShutdown(s.id, true);
      await cloud.afterTick();
      expect(stops).toBe(1);
      await cloud.refresh(s.id);
      await cloud.afterTick();
      expect(stops).toBe(1);
      expect(cloud.list().runtimes[0].operation?.uncertain).toBe(true);
      released = true;
      await cloud.refresh(s.id);
      await cloud.afterTick();
      expect(stops).toBe(1);
      expect(cloud.exitNotice().pending).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('a new task during stopped-instance refresh prevents GPU release', async () =>
  withContinuousFixture(async (f) => {
    let stops = 0,
      onRead: (() => void) | undefined;
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        stops++;
        req.resume();
        res.end(JSON.stringify({ code: 0, success: true }));
        return;
      }
      onRead?.();
      onRead = undefined;
      res.end(
        JSON.stringify({ code: 0, success: true, id: 'race', status: 'shutdown', retain: false }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 5)),
        settings = new SettingsService(f.db, f.root, vault),
        cloud = new CloudService(
          f.db,
          settings,
          vault,
          () => {},
          (t) => new XiangongClient(t, url),
        ),
        a = await cloud.savePlatformSettings({ name: 'A', token: 'secret' }),
        s = await cloud.connect({
          accountId: a.id,
          instanceId: 'race',
          name: 'race',
          baseUrl: url,
          headers: [],
          autoShutdown: false,
        });
      await cloud.scheduleShutdown(s.id, true);
      onRead = () => {
        f.db.put('job', 'new-job', { status: 'created', snapshot: { serviceId: s.id } });
      };
      await cloud.afterTick();
      expect(stops).toBe(0);
      expect(cloud.exitNotice().pending).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('blank cloud account name is fetched without storing profile details; failed lookup preserves credentials', async () =>
  withContinuousFixture(async (f) => {
    let reject = false,
      requests = 0;
    const server = createServer((req, res) => {
      expect(req.url).toBe('/open/whoami');
      requests++;
      res.end(
        JSON.stringify(
          reject
            ? { success: false, code: 401 }
            : {
                success: true,
                code: 0,
                nickname: 'Platform nickname',
                phone: 'private-phone',
                uuid: 'profile-id',
              },
        ),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}`,
        vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 4)),
        settings = new SettingsService(f.db, f.root, vault),
        cloud = new CloudService(
          f.db,
          settings,
          vault,
          () => {},
          (t) => new XiangongClient(t, url),
        );
      expect(await cloud.lookupAccountName({ token: 'old-secret' })).toEqual({
        name: 'Platform nickname',
      });
      expect(cloud.list().accounts).toHaveLength(0);
      const a = await cloud.savePlatformSettings({ token: 'old-secret' });
      expect(await cloud.lookupAccountName({ id: a.id })).toEqual({ name: 'Platform nickname' });
      expect(a.name).toBe('Platform nickname');
      expect(JSON.stringify(cloud.list())).not.toContain('private-phone');
      expect(JSON.stringify(cloud.list())).not.toContain('profile-id');
      const renamed = await cloud.savePlatformSettings({
        id: a.id,
        revision: a.revision,
        name: 'My alias',
      });
      expect(renamed.name).toBe('My alias');
      expect(requests).toBe(3);
      expect(vault.get(`cloud:${a.id}:token`)).toBe('old-secret');
      reject = true;
      await expect(
        cloud.savePlatformSettings({
          id: a.id,
          revision: renamed.revision,
          name: '  ',
          token: 'new-secret',
        }),
      ).rejects.toMatchObject({ code: 'CLOUD_REJECTED' });
      expect(vault.get(`cloud:${a.id}:token`)).toBe('old-secret');
      expect(cloud.list().accounts[0].name).toBe('My alias');
      await expect(cloud.savePlatformSettings({ token: 'invalid' })).rejects.toThrow();
      expect(cloud.list().accounts).toHaveLength(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test.each([0, 200])(
  'cloud accepts success code %s for account, instance and power APIs',
  async (code) => {
    const server = createServer((req, res) => {
      req.resume();
      const payload =
        req.url === '/open/whoami'
          ? { nickname: 'Cloud user' }
          : req.url === '/open/instances'
            ? { list: [{ id: 'i', name: 'GPU', status: 'running' }] }
            : req.url === '/open/instance/i'
              ? { id: 'i', name: 'GPU', status: 'running' }
              : {};
      res.end(JSON.stringify({ code, data: payload }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const client = new XiangongClient(
        'test-token',
        `http://127.0.0.1:${(server.address() as any).port}`,
      );
      expect(await client.accountName()).toBe('Cloud user');
      expect(await client.list()).toHaveLength(1);
      expect((await client.get('i')).id).toBe('i');
      await expect(client.boot('i')).resolves.toBeUndefined();
      await expect(client.shutdown('i', true)).resolves.toBeUndefined();
      await expect(client.shutdown('i', false)).resolves.toBeUndefined();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
);
test.each([
  { code: 200, success: false },
  { code: 401, success: true },
  { code: 500 },
  { code: 0, success: false },
])('cloud never accepts explicit failure %#', async (body) => {
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const client = new XiangongClient(
      'test-token',
      `http://127.0.0.1:${(server.address() as any).port}`,
    );
    await expect(client.boot('i')).rejects.toMatchObject({ code: 'CLOUD_REJECTED' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('platform settings update the existing configuration and retain instance bindings', async () =>
  withContinuousFixture(async (f) => {
    const vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 6)),
      settings = new SettingsService(f.db, f.root, vault),
      cloud = new CloudService(f.db, settings, vault, () => {});
    const legacy = f.db.put('cloud_account', 'existing-account', {
      provider: 'xiangong' as const,
      name: 'Existing',
      hasToken: true,
    }).data;
    vault.set(`cloud:${legacy.id}:token`, 'original');
    const service = settings.saveComfyService({
      name: 'GPU',
      baseUrl: 'http://127.0.0.1:8188',
      headers: [],
      enabled: true,
      cloud: { provider: 'xiangong', accountId: legacy.id, instanceId: 'i', autoShutdown: false },
    });
    expect(cloud.list().platform.account?.id).toBe(legacy.id);
    const saved = await cloud.savePlatformSettings({
      revision: legacy.revision,
      name: 'Updated',
      token: 'updated',
    });
    expect(saved.id).toBe(legacy.id);
    expect(cloud.list().accounts).toHaveLength(1);
    expect(vault.get(`cloud:${legacy.id}:token`)).toBe('updated');
    expect(settings.resolveComfy(service.id).cloud?.accountId).toBe(legacy.id);
    await expect(
      cloud.savePlatformSettings({ name: 'Duplicate', token: 'another' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(cloud.list().accounts).toHaveLength(1);
  }));

test.each(['无GPU可用', '暂无可用的 GPU', 'GPU资源不足', 'No GPUs available'])(
  'boot reports confirmed GPU shortage: %s',
  async (msg) => {
    const server = createServer((req, res) => {
      req.resume();
      res.end(JSON.stringify({ code: 1003, success: false, msg }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const client = new XiangongClient(
        'token',
        `http://127.0.0.1:${(server.address() as any).port}`,
      );
      await expect(client.boot('i')).rejects.toMatchObject({ code: 'CLOUD_NO_GPU' });
      await expect(client.shutdown('i', true)).rejects.toMatchObject({ code: 'CLOUD_REJECTED' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
);
test.each(['余额不足', '无GPU使用权限', ''])(
  '1003 alone is not treated as a GPU shortage: %s',
  async (msg) => {
    const server = createServer((req, res) => {
      req.resume();
      res.end(JSON.stringify({ code: 1003, success: false, msg }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      await expect(
        new XiangongClient('token', `http://127.0.0.1:${(server.address() as any).port}`).boot('i'),
      ).rejects.toMatchObject({ code: 'CLOUD_REJECTED' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
);
