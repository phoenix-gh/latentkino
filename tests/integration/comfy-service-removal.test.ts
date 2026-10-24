import { CloudService } from '../../src/features/cloud/service';
import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { cloudKey } from '../../src/features/cloud/types';

test('removing a service clears its default and preserves history while rejecting new submissions', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      s = settings.saveComfyService({
        name: 'Local',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [],
        enabled: true,
      });
    settings.setActiveComfyService({ serviceId: s.id });
    f.db.put('job', 'finished', { status: 'succeeded', snapshot: { serviceId: s.id } });
    settings.removeComfyService({ serviceId: s.id, revision: s.revision });
    expect(settings.list().services).toHaveLength(0);
    expect(settings.list().activeComfyServiceId).toBeUndefined();
    expect(f.db.require<any>('job', 'finished').status).toBe('succeeded');
    expect(() => settings.generationServiceId(s.id)).toThrow(/已删除/);
    expect(() => settings.saveComfyService(s)).toThrow(/已删除/);
  }));
test('cloud services are read only and expose safe origin metadata', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      account = f.db.put('cloud_account', 'account', { name: '我的账号' }).data,
      binding = {
        provider: 'xiangong' as const,
        accountId: account.id,
        instanceId: 'instance',
        autoShutdown: false,
      },
      s = settings.saveComfyService({
        name: 'GPU',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [],
        enabled: true,
        cloud: binding,
      });
    f.db.put('cloud_runtime', cloudKey(binding), {
      instance: { gpuModel: 'RTX 4090', status: 'running' },
    });
    expect(() => settings.saveComfyService({ ...s, name: 'change', cloud: undefined })).toThrow(
      /不支持在这里编辑/,
    );
    expect(settings.list().cloudConnections?.[s.id]).toEqual({
      accountName: '我的账号',
      instanceId: 'instance',
      gpuModel: 'RTX 4090',
      status: 'running',
    });
    settings.removeComfyService({ serviceId: s.id, revision: s.revision });
    expect(settings.list().services).toHaveLength(0);
    expect(f.db.require<any>('cloud_runtime', cloudKey(binding)).instance.status).toBe('running');
  }));
test('active jobs and pending instance operations protect service removal', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      a = f.db.put('cloud_account', 'a', {}).data,
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'gpu',
        autoShutdown: false,
      },
      s = settings.saveComfyService({
        name: 'GPU',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [],
        enabled: true,
        cloud: binding,
      }),
      alias = settings.saveComfyService({
        name: 'Alias',
        baseUrl: s.baseUrl,
        headers: [],
        enabled: true,
        cloud: binding,
      });
    f.db.put('job', 'active', { status: 'queued', snapshot: { serviceId: alias.id } });
    expect(() => settings.removeComfyService({ serviceId: s.id, revision: s.revision })).toThrow(
      /未完成任务/,
    );
    f.db.put('job', 'active', { status: 'interrupted', snapshot: { serviceId: alias.id } });
    f.db.put('cloud_runtime', cloudKey(binding), { shutdownRequested: true });
    expect(() => settings.removeComfyService({ serviceId: s.id, revision: s.revision })).toThrow(
      /操作尚未完成/,
    );
  }));

test('cloud connection settings update address in place, preserve binding and secrets, and reject stale or busy edits', async () =>
  withContinuousFixture(async (f) => {
    const stored = new Map<string, string>(),
      vault = {
        get: (k: string) => stored.get(k) ?? '',
        set: (k: string, v: string) => {
          stored.set(k, v);
        },
      },
      settings = new SettingsService(f.db, f.root, vault),
      cloud = new CloudService(f.db, settings, vault, () => {}),
      a = f.db.put('cloud_account', 'a', {}).data,
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'gpu',
        autoShutdown: true,
      },
      s = settings.saveComfyService({
        name: 'GPU',
        baseUrl: 'http://127.0.0.1:8188',
        headers: [
          { name: 'Authorization', value: 'private-token', sensitive: true, enabled: true },
        ],
        enabled: true,
        cloud: binding,
      });
    try {
      const input = {
        serviceId: s.id,
        revision: s.revision,
        name: 'New GPU',
        baseUrl: 'https://new.example.test/',
        headers: s.headers,
      };
      const saved = await cloud.updateConnection(input);
      expect(saved.id).toBe(s.id);
      expect(saved.baseUrl).toBe('https://new.example.test');
      expect(saved.cloud).toEqual(binding);
      expect(settings.resolveComfy(saved.id).headers[0].value).toBe('private-token');
      expect(() => settings.saveComfyService(saved)).toThrow(/不支持在这里编辑/);
      await expect(cloud.updateConnection(input)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      f.db.put('job', 'busy', { status: 'queued', snapshot: { serviceId: s.id } });
      await expect(
        cloud.updateConnection({ ...input, revision: saved.revision }),
      ).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      expect(settings.resolveComfy(saved.id).baseUrl).toBe(saved.baseUrl);
    } finally {
      cloud.dispose();
    }
  }));
