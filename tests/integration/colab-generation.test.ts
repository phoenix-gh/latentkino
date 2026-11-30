import { afterEach, expect, test, vi } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ColabService } from '../../src/features/cloud/colab-service';
import { ColabDrive } from '../../src/features/cloud/colab-drive';
import * as sshModule from '../../src/features/cloud/colab-ssh';
import { WorkflowService } from '../../src/features/workflows/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import type { Job } from '../../src/shared/domain';
import { modelCatalog, modelPresets, type ColabModel } from '../../src/shared/colab-library';
import { openDatabase } from '../../src/storage/database';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test('历史模型跨工作目录和账号收录，开机清单和缓存仍由各目录选择', async () => {
  const db = openDatabase(':memory:');
  const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
  const first: ColabModel = {
    name: 'legacy.gguf',
    category: 'loras',
    url: 'https://example.org/first',
    cache: true,
  };
  const preferred = { ...first, url: 'https://example.org/second', cache: false };
  const otherCategory = { ...first, category: 'unet' as const };
  db.put('preference', 'colab-machine', {
    workspace: { id: 'selected', name: '当前目录' },
    libraries: {
      selected: { models: [preferred], plugins: [] },
      previous: { models: [first, otherCategory], plugins: [] },
    },
  });
  const colab = new ColabService(db, secrets);
  try {
    const catalog = [
      { name: preferred.name, category: preferred.category, url: preferred.url },
      { name: otherCategory.name, category: otherCategory.category, url: otherCategory.url },
    ];
    const settings = new SettingsService(db, '.', secrets);
    expect(settings.list().registeredModels).toEqual(catalog);
    expect(colab.state().library.models).toEqual([preferred]);
    await colab.changeLibrary({
      kind: 'removeModel',
      category: preferred.category,
      name: preferred.name,
    });
    expect(settings.list().registeredModels).toEqual(catalog);
    colab.connect({
      client_id: 'a',
      client_secret: 'b',
      refresh_token: 'c',
      sub: 'new',
      email: 'new@example.org',
    });
    expect(colab.state().workspace).toBeUndefined();
    expect(colab.state().library.models).toEqual([]);
    expect(settings.list().registeredModels).toEqual(catalog);
  } finally {
    colab.dispose();
    db.close();
  }
});
test('模型源可恢复内置地址，移除自定义来源后开机清单不再准备该模型', async () => {
  const db = openDatabase(':memory:');
  const builtin = modelPresets[0];
  const custom = { ...builtin.model, name: 'custom.gguf', cache: true };
  db.put('preference', 'colab-machine', {
    workspace: { id: 'w', name: '目录' },
    libraries: { w: { plugins: [], models: [custom, builtin.model] } },
  });
  const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
  const service = new ColabService(db, secrets);
  const settings = new SettingsService(db, '.', secrets);
  try {
    const mirror = 'https://example.org/mirror';
    await expect(
      service.changeLibrary({
        kind: 'registerModel',
        createOnly: true,
        model: { ...builtin.model, url: mirror },
      }),
    ).rejects.toThrow('已收录同名模型');
    await service.changeLibrary({
      kind: 'registerModel',
      model: { ...builtin.model, url: mirror },
    });
    expect(service.state().library.models[1].url).toBe(mirror);
    await service.changeLibrary({ kind: 'removeModelSource', ...builtin.model });
    expect(modelCatalog(settings.list().registeredModels ?? [])[0]).toEqual(builtin);
    await service.changeLibrary({ kind: 'removeModelSource', ...custom });
    expect(service.state().library.models).toEqual([builtin.model]);
    await expect(service.changeLibrary({ kind: 'selectModel', ...custom })).rejects.toThrow(
      '模型源已移除',
    );
  } finally {
    service.dispose();
    db.close();
  }
});
test('插件源迁移后可离线编辑，移除来源不触发卸载，重启后仍保留选择', async () => {
  const db = openDatabase(':memory:');
  const oldRepo = 'https://github.com/fixture/old';
  const newRepo = 'https://github.com/fixture/new';
  const installed = { repo: oldRepo, installed: true };
  db.put('preference', 'colab-machine', {
    workspace: { id: 'w', name: '目录' },
    libraries: { w: { plugins: [installed], models: [] } },
  });
  const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
  const service = new ColabService(db, secrets);
  const settings = new SettingsService(db, '.', secrets);
  try {
    expect(settings.list().pluginSources).toContain(oldRepo);
    await service.changeLibrary({
      kind: 'savePluginSource',
      previousRepo: oldRepo,
      repo: newRepo + '.git/',
    });
    expect(settings.list().pluginSources).toContain(newRepo);
    expect(settings.list().pluginSources).not.toContain(oldRepo);
    await expect(
      service.changeLibrary({ kind: 'savePluginSource', repo: newRepo.toLowerCase() }),
    ).rejects.toThrow('已在列表');
    expect(service.state().library.plugins).toEqual([installed]);
    const builtin = 'https://github.com/city96/ComfyUI-GGUF';
    await service.changeLibrary({ kind: 'removePluginSource', repo: builtin });
    await service.changeLibrary({ kind: 'removePluginSource', repo: newRepo });
    const reopened = new ColabService(db, secrets);
    try {
      expect(settings.list().pluginSources).not.toContain(builtin);
      expect(settings.list().pluginSources).not.toContain(newRepo);
      expect(reopened.state().library.plugins).toEqual([installed]);
    } finally {
      reopened.dispose();
    }
  } finally {
    service.dispose();
    db.close();
  }
});
test.each([false, true])(
  '视频补录后按队列开机、准备工作流并提交（首次分配 GPU 无库存：%s）',
  async (noCapacity) =>
    withContinuousFixture(async (fixture) => {
      const { db } = fixture;
      const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
      const spec = { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' };
      const custom: ColabModel = {
        name: 'owned/model.safetensors',
        category: 'loras',
        url: 'https://example.org/model',
        cache: false,
      };
      const next = modelPresets[1].model;
      const ordinary = modelPresets[2].model;
      secrets.set(
        'colab-account',
        JSON.stringify({
          client_id: 'a',
          client_secret: 'b',
          refresh_token: 'c',
          sub: 'account',
          email: 'fixture@example.org',
          driveGranted: true,
        }),
      );
      db.put('preference', 'colab-machine', {
        spec,
        workspace: { id: 'w', name: '目录', snapshots: 'snap' },
        libraries: { w: { models: [ordinary], plugins: [] } },
      });
      const colab = new ColabService(db, secrets);
      const settings = new SettingsService(db, fixture.root, secrets, () => colab.endpoint());
      const service = settings.list().services.find((item) => item.colab)!;
      const workflows = new WorkflowService(db);
      const workflow = workflows.save({
        name: '模型优先',
        outputType: 'video',
        modes: ['T2VA'],
        serviceId: service.id,
        mappings: [],
        template: {
          loader: {
            class_type: 'LoraLoader',
            inputs: { lora_name: custom.name.replace('/', '\\') },
          },
          output: { class_type: 'SaveVideo', inputs: { model: ['loader', 0] } },
          unused: { class_type: 'VAELoader', inputs: { vae_name: 'unused.safetensors' } },
        },
      });
      const following = workflows.save({
        name: '下一条',
        outputType: 'video',
        serviceId: service.id,
        mappings: [],
        template: {
          loader: { class_type: 'VAELoader', inputs: { vae_name: next.name } },
          output: { class_type: 'SaveVideo', inputs: { model: ['loader', 0] } },
        },
      });
      const jobs = new GenerationService(
        db,
        fixture.projects,
        fixture.assets,
        settings,
        () => {},
        undefined,
        undefined,
        undefined,
        colab,
      );
      const submit = (workflowId: string) =>
        jobs.trial({
          projectId: fixture.project.id,
          workflowId,
          parameters: { prompt: 'fixture' },
        });
      const segment = fixture.projects.workspace(fixture.video.id).segments[0];
      fixture.projects.saveSegment({
        ...segment,
        generationMode: 'T2VA',
        plannedSeconds: 1,
        prompts: { zh: '向前', en: 'forward', submitLanguage: 'en', syncState: 'synced' },
      });
      const [first] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        mode: 'T2VA',
        workflowId: workflow.id,
      });
      submit(following.id);
      const events: string[] = [];
      const snapshot = {
        id: 'snap',
        name: 'ComfyUI_bundle.tar.zst',
        size: '1',
        md5Checksum: '1'.repeat(32),
      };
      vi.spyOn(ColabDrive.prototype, 'inventory').mockResolvedValue({ snapshot });
      vi.spyOn(ColabDrive.prototype, 'modelLocation').mockResolvedValue({
        parent: 'models',
        file: undefined,
      });
      let warm = false;
      const ssh = {
        alive: true,
        close: vi.fn(),
        tunnel: vi.fn(async () => 'http://127.0.0.1:23456'),
        run: vi.fn(async (action: string, args: Record<string, any>) => {
          if (action === 'runtimeReady') return { ready: warm };
          if (action === 'environment') return { ready: true };
          if (action === 'prepareGeneration' || action === 'models') {
            expect(args.items).toHaveLength(1);
            events.push(action + ':' + args.items[0].model.name);
            return [{ md5: '2'.repeat(32), size: 12 }];
          }
          if (action === 'start') {
            warm = true;
            events.push('start');
            return {};
          }
          throw Error(action);
        }),
      };
      vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(
        ssh as unknown as sshModule.ColabSsh,
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit = {}) => {
          if (url.endsWith('/token'))
            return Response.json({ access_token: 'test', expires_in: 3600 });
          if (url.endsWith('/runtimespecs'))
            return Response.json({ runtimeSpecs: [{ eligible: true, key: spec }] });
          if (url.includes('requestId=')) {
            if (noCapacity && !events.includes('capacity')) {
              events.push('capacity');
              return Response.json({
                name: 'operations/no-capacity',
                done: true,
                error: {
                  code: 8,
                  message:
                    'CreateAssignment: generic::resource_exhausted: assignWithRetry: after 1 retries: context deadline exceeded',
                },
              });
            }
            events.push('boot');
            return Response.json({ name: 'operations/boot', done: true });
          }
          if (url.includes('/runtimes/'))
            return Response.json({ connectionInfo: { url: 'https://example.org', token: 'test' } });
          if (url === 'http://127.0.0.1:23456/prompt') {
            expect(JSON.parse(String(init.body)).prompt.loader.inputs.lora_name).toBe(custom.name);
            expect(Object.keys(JSON.parse(String(init.body)).prompt).sort()).toEqual([
              'loader',
              'output',
            ]);
            events.push('submit');
            return Response.json({ prompt_id: 'remote' });
          }
          throw Error(url);
        }),
      );
      try {
        await jobs.tick();
        expect(db.require<Job>('job', first.id).preparationDetail).toContain(custom.name);
        expect(events).toEqual([]);
        await colab.changeLibrary({ kind: 'registerModel', model: custom });
        expect(colab.state().library.models).toEqual([ordinary]);
        await jobs.tick();
        if (noCapacity) {
          await vi.waitFor(() => expect(events).toEqual(['capacity']));
          await jobs.tick();
          const waiting = db.require<Job>('job', first.id);
          expect(waiting.status).toBe('waiting_instance');
          expect(waiting.preparationDetail).toContain('T4 · 默认规格');
          expect(waiting.preparationDetail).toContain('分配失败');
          expect(Date.parse(waiting.nextAttemptAt!)).toBeGreaterThan(Date.now());
          // 分配失败后机器回到关机，界面仍需知道任务会自动再次开机。
          expect(colab.state()).toMatchObject({
            phase: 'off',
            generationBoot: { status: 'waiting', nextAttemptAt: waiting.nextAttemptAt },
          });
          await jobs.tick();
          expect(events).toEqual(['capacity']);
          vi.spyOn(Date, 'now').mockReturnValue(Date.parse(waiting.nextAttemptAt!) + 1);
          await jobs.tick();
        }
        await vi.waitFor(() => expect(colab.endpoint()).toContain('23456'));
        expect(colab.state().generationBoot).toBeUndefined();
        const priorEvents = noCapacity ? ['capacity'] : [];
        expect(events).toEqual([
          ...priorEvents,
          'boot',
          'prepareGeneration:' + custom.name,
          'start',
        ]);
        await jobs.tick();
        await vi.waitFor(() => expect(events).toContain('models:' + ordinary.name));
        expect(events).toEqual([
          ...priorEvents,
          'boot',
          'prepareGeneration:' + custom.name,
          'start',
          'submit',
          'models:' + next.name,
          'models:' + ordinary.name,
        ]);
        expect(db.require<Job>('job', first.id)).toMatchObject({
          status: 'queued',
          remotePromptId: 'remote',
        });
        expect(jobs.list().items.find((job) => job.id === first.id)?.serviceName).toBe(
          'Google Colab',
        );
      } finally {
        colab.dispose();
      }
    }),
);

test('运行中的手动下载继续，任务接管队列里相同的模型并排在普通下载之前', async () => {
  const db = openDatabase(':memory:');
  const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
  secrets.set(
    'colab-account',
    JSON.stringify({
      client_id: 'a',
      client_secret: 'b',
      refresh_token: 'c',
      sub: 'account',
      email: 'fixture@example.org',
      driveGranted: true,
    }),
  );
  db.put('preference', 'colab-machine', {
    workspace: { id: 'w', name: '目录', snapshots: 'snap' },
    spec: { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' },
    machine: { id: 'machine', phase: 'running', requestId: 'request' },
  });
  const colab = new ColabService(db, secrets);
  const [active, ordinary, required] = modelPresets.map(({ model }) => model);
  const transfers: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(ColabDrive.prototype, 'modelLocation').mockResolvedValue({
    parent: 'dir',
    file: undefined,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/token')
        ? Response.json({ access_token: 'access', expires_in: 3600 })
        : Response.json({ connectionInfo: { url: 'https://example.org', token: 'test' } }),
    ),
  );
  const ssh = {
    alive: true,
    close: vi.fn(),
    tunnel: vi.fn(async () => 'http://127.0.0.1:22345'),
    run: vi.fn(async (action: string, args: Record<string, any>) => {
      if (action === 'runtimeReady') return { ready: true };
      if (action !== 'models') throw Error(action);
      const name = args.items[0].model.name;
      transfers.push(name);
      if (name === active.name) await gate;
      return [{ md5: '1'.repeat(32), size: 12 }];
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  const download = (model: ColabModel) =>
    colab.changeLibrary({ kind: 'downloadModel', category: model.category, name: model.name });
  try {
    const first = download(active);
    const second = download(ordinary);
    const third = download(required);
    const request = { jobId: 'video', dependencies: [required], active: () => true };
    expect(colab.prepareGeneration(request).status).toBe('waiting_service');
    await vi.waitFor(() => expect(transfers).toEqual([active.name]));
    release();
    await Promise.all([first, second, third]);
    expect(transfers).toEqual([active.name, required.name, ordinary.name]);
    expect(colab.prepareGeneration(request)).toEqual({ status: 'ready', runtimeId: 'machine' });
  } finally {
    release();
    colab.dispose();
    db.close();
  }
});
