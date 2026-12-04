import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { XiangongClient } from '../../src/features/cloud/xiangong-client';
import { CloudService } from '../../src/features/cloud/service';
import { ColabService } from '../../src/features/cloud/colab-service';
import { GenerationService } from '../../src/features/jobs/service';
import type { XiangongSshConnection } from '../../src/features/cloud/xiangong-ssh';
import { changeSource, setCloudPlugin } from '../../src/features/comfy/source-catalog';
import { modelPresets } from '../../src/shared/colab-library';
import type { Job } from '../../src/shared/domain';

function createMockSsh(
  handler: (
    action: string,
    params: Record<string, unknown>,
    onProgress?: (line: string) => void,
  ) => Promise<any>,
) {
  const calls: { action: string; params: Record<string, unknown> }[] = [];
  const ssh: XiangongSshConnection = {
    alive: true,
    close: vi.fn(() => {
      ssh.alive = false;
    }),
    run: vi.fn(async (action, params = {}, onProgress) => {
      calls.push({ action, params });
      return handler(action, params, onProgress);
    }),
  };
  return { ssh, calls };
}

test('XiangongClient 解析 SSH 凭据供后台连接使用，同时彻底隔离敏感字段不外泄', async () => {
  let status = 'running';
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const raw = {
      id: 'inst-ssh',
      name: 'RTX 4090',
      status,
      gpu_model: 'RTX 4090',
      web_url: 'https://comfy.xiangong.test',
      ssh_domain: 'ssh-cn.xiangong.test',
      ssh_port: '32150',
      ssh_user: 'root',
      password: 'super-secret-ssh-password',
      ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIpubliconly',
      jupyter_token: 'super-secret-jupyter',
    };
    if (req.url === '/open/instances') {
      res.end(JSON.stringify({ code: 0, success: true, list: [raw] }));
      return;
    }
    res.end(JSON.stringify({ code: 0, success: true, ...raw }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const client = new XiangongClient('cloud-token', baseUrl);
    const list = await client.list();
    expect(list[0].sshAvailable).toBe(true);
    expect(JSON.stringify(list)).not.toContain('super-secret');
    expect(JSON.stringify(list)).not.toContain('ssh-cn.xiangong.test');

    const sshConfig = await client.getSshConfig('inst-ssh');
    expect(sshConfig).toEqual({
      host: 'ssh-cn.xiangong.test',
      port: 32150,
      username: 'root',
      password: 'super-secret-ssh-password',
      privateKey: undefined,
    });

    status = 'shutdown';
    await expect(client.getSshConfig('inst-ssh')).rejects.toThrow('实例未在运行');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('插件清单在 Colab 与仙宫云之间共享，并兼容迁移旧版 Colab 清单', async () =>
  withContinuousFixture(async (fixture) => {
    const legacyRepo = 'https://github.com/kijai/ComfyUI-KJNodes';
    const addedRepo = 'https://github.com/rgthree/rgthree-comfy';
    fixture.db.put('preference', 'colab-machine', {
      workspace: { id: 'ws-1', name: '默认目录' },
      libraries: {
        'ws-1': { plugins: [{ repo: legacyRepo, installed: true }], models: [] },
      },
    });
    const secrets = new EncryptedSecretStore(fixture.db, Buffer.alloc(32, 3));
    const settings = new SettingsService(fixture.db, fixture.root, secrets);
    const colab = new ColabService(fixture.db, secrets);
    const server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          code: 0,
          success: true,
          id: 'inst-1',
          name: 'GPU 1',
          status: 'shutdown',
          web_url: 'http://127.0.0.1:1',
        }),
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    const cloud = new CloudService(
      fixture.db,
      settings,
      secrets,
      () => {},
      (token) => new XiangongClient(token, url),
    );
    try {
      const account = await cloud.savePlatformSettings({ name: '仙宫云', token: 'tk' });
      const service = await cloud.connect({
        accountId: account.id,
        instanceId: 'inst-1',
        name: '仙宫 4090',
        baseUrl: url,
        headers: [],
        autoShutdown: false,
      });

      // 仙宫云直接看到从旧版 Colab 迁移出的共享插件清单。
      expect(cloud.comfyState(service.id).plugins).toEqual([{ repo: legacyRepo, installed: true }]);

      // 在仙宫云关机状态下修改共享插件清单，Colab 立即同步看到新增插件。
      await cloud.changeComfyLibrary(service.id, {
        kind: 'plugin',
        repo: addedRepo,
        installed: true,
      });
      expect(colab.state().library.plugins).toEqual([
        { repo: legacyRepo, installed: true },
        { repo: addedRepo, installed: true },
      ]);
    } finally {
      cloud.dispose();
      colab.dispose();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));

test('仙宫云提交任务前自动同步插件、空闲重启、复用磁盘已有模型、等待补录并预取下一任务模型', async () =>
  withContinuousFixture(async (fixture) => {
    const installedPlugin = 'https://github.com/kijai/ComfyUI-KJNodes';
    const nextModel = modelPresets[1].model;
    const submittedPrompts: any[] = [];
    let runningPromptIds: string[] = [];
    const finishedPromptIds = new Set<string>();
    const diskModels = new Set<string>(['checkpoints/preinstalled.safetensors']);
    let pluginInstalledOnDisk = false;
    let restartCount = 0;

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/open/')) {
        const remote = {
          id: 'inst-gen',
          name: 'GPU Gen',
          status: 'running',
          gpu_model: 'RTX 4090',
          web_url: `http://127.0.0.1:${(server.address() as any).port}`,
          ssh_domain: 'ssh.xiangong.test',
          ssh_port: '22022',
          ssh_user: 'root',
          password: 'ssh-secret-value',
        };
        res.end(JSON.stringify({ code: 0, success: true, ...remote }));
        return;
      }
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: { comfyui_version: '0.3.0' } }));
        return;
      }
      if (req.url === '/queue') {
        res.end(
          JSON.stringify({
            queue_running: runningPromptIds.map((id, i) => [i, id]),
            queue_pending: [],
          }),
        );
        return;
      }
      if (req.url === '/prompt') {
        let body = '';
        req.on('data', (chunk) => (body += chunk.toString()));
        req.on('end', () => {
          const parsed = JSON.parse(body);
          submittedPrompts.push(parsed.prompt);
          const id = 'prompt-' + submittedPrompts.length;
          runningPromptIds.push(id);
          res.end(JSON.stringify({ prompt_id: id }));
        });
        return;
      }
      if (req.url?.startsWith('/history/')) {
        const promptId = req.url.split('/').pop()!;
        res.end(
          JSON.stringify(
            finishedPromptIds.has(promptId)
              ? {
                  [promptId]: {
                    status: { completed: true },
                    outputs: { '1': { images: [{ filename: 'forest.png' }] } },
                  },
                }
              : {},
          ),
        );
        return;
      }
      if (req.url?.startsWith('/view?')) {
        res.end(readFileSync(resolve('tests/fixtures/visuals/forest.png')));
        return;
      }
      res.end('{}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;

    const mockSsh = createMockSsh(async (action, params, onProgress) => {
      if (action === 'syncPlugins') {
        const changed = !pluginInstalledOnDisk;
        pluginInstalledOnDisk = true;
        onProgress?.('安装插件 ComfyUI-KJNodes');
        return {
          changed,
          installed: changed ? [installedPlugin] : [],
          skipped: changed ? [] : [installedPlugin],
          environment: {
            comfyDir: '/root/ComfyUI',
            pythonPath: '/opt/conda/bin/python',
            modelsDir: '/root/ComfyUI/models',
            customNodesDir: '/root/ComfyUI/custom_nodes',
            installedRepos: [installedPlugin.toLowerCase()],
            installedFolders: ['comfyui-kjnodes'],
            comfyRunning: true,
          },
        };
      }
      if (action === 'restartComfy') {
        restartCount += 1;
        return { restarted: true, port: 8188 };
      }
      if (action === 'checkModels') {
        const deps = (params.dependencies as { category?: string; name: string }[]) ?? [];
        const existing = [];
        const missing = [];
        for (const dep of deps) {
          const key = `${dep.category ?? ''}/${dep.name}`;
          if (diskModels.has(key)) existing.push(dep);
          else missing.push(dep);
        }
        return { existing, missing };
      }
      if (action === 'models') {
        const items = (params.items as { model: { category: string; name: string } }[]) ?? [];
        for (const item of items) {
          diskModels.add(`${item.model.category}/${item.model.name}`);
          onProgress?.(`下载 ${item.model.name} · 100%`);
        }
        return items.map(() => ({ size: 1024, reused: false }));
      }
      throw new Error('unexpected action: ' + action);
    });

    const secrets = new EncryptedSecretStore(fixture.db, Buffer.alloc(32, 4));
    const settings = new SettingsService(fixture.db, fixture.root, secrets);
    const cloud = new CloudService(
      fixture.db,
      settings,
      secrets,
      () => {},
      (token) => new XiangongClient(token, url),
      async () => mockSsh.ssh,
    );
    try {
      setCloudPlugin(fixture.db, installedPlugin, true);
      const account = await cloud.savePlatformSettings({ name: '仙宫云', token: 'tk' });
      const service = await cloud.connect({
        accountId: account.id,
        instanceId: 'inst-gen',
        name: '仙宫 GPU',
        baseUrl: url,
        headers: [],
        autoShutdown: false,
      });

      const workflow1 = fixture.db.put('workflow', 'wf-1', {
        name: '首任务工作流',
        serviceId: service.id,
        outputType: 'image',
        enabled: true,
        modes: ['T2VA'],
        template: {
          '1': {
            class_type: 'CheckpointLoaderSimple',
            inputs: {
              ckpt_name: 'preinstalled.safetensors',
              lora_name: 'custom\\missing-lora.safetensors',
            },
          },
        },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
      }).data;

      const workflow2 = fixture.db.put('workflow', 'wf-2', {
        name: '后续任务工作流',
        serviceId: service.id,
        outputType: 'image',
        enabled: true,
        modes: ['T2VA'],
        template: {
          '1': {
            class_type: 'VAELoader',
            inputs: { vae_name: nextModel.name },
          },
        },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
      }).data;

      const jobs = new GenerationService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        settings,
        () => {},
        cloud,
      );
      const job1 = jobs.trial({
        projectId: fixture.project.id,
        workflowId: workflow1.id,
        parameters: { prompt: 'scene 1' },
      });
      const job2 = jobs.trial({
        projectId: fixture.project.id,
        workflowId: workflow2.id,
        parameters: { prompt: 'scene 2' },
      });

      // 第一轮：触发后台插件同步、空闲重启与磁盘模型检查，发现 missing-lora 未收录而暂停等待补录。
      await jobs.tick();
      await vi.waitFor(async () => {
        await jobs.tick();
        expect(fixture.db.require<Job>('job', job1.id).preparationDetail).toContain('待补录模型');
      });
      expect(fixture.db.require<Job>('job', job1.id).preparationDetail).toContain(
        'custom/missing-lora.safetensors',
      );
      // 镜像里已有但未录入模型源的 preinstalled.safetensors 不应被要求补录。
      expect(fixture.db.require<Job>('job', job1.id).preparationDetail).not.toContain(
        'preinstalled.safetensors',
      );
      expect(restartCount).toBe(1);
      expect(submittedPrompts).toHaveLength(0);

      // 补录缺失模型地址后，自动继续下载并提交，同时将 Windows 路径分隔符归一化为 Linux 斜杠。
      changeSource(fixture.db, {
        kind: 'registerModel',
        model: {
          category: 'loras',
          name: 'custom/missing-lora.safetensors',
          url: 'https://example.test/models/missing-lora.safetensors',
        },
      });
      await vi.waitFor(async () => {
        await jobs.tick();
        expect(fixture.db.require<Job>('job', job1.id).status).toBe('queued');
      });
      expect(submittedPrompts).toHaveLength(1);
      expect(submittedPrompts[0]['1'].inputs.lora_name).toBe('custom/missing-lora.safetensors');
      expect(diskModels.has('loras/custom/missing-lora.safetensors')).toBe(true);

      // job1 运行期间，后台自动预取同一仙宫云实例上 job2 所需的模型。
      await jobs.tick();
      await vi.waitFor(() => {
        expect(diskModels.has(`${nextModel.category}/${nextModel.name}`)).toBe(true);
      });

      // job1 完成后同一轮 tick 就会放开服务，job2 直接命中模型就绪缓存提交，不再发起重复 SSH 检测或下载。
      const sshCallsBeforeJob2 = mockSsh.calls.length;
      runningPromptIds = [];
      finishedPromptIds.add('prompt-1');
      await jobs.tick();
      expect(fixture.db.require<Job>('job', job1.id).status).toBe('succeeded');
      expect(fixture.db.require<Job>('job', job2.id).status).toBe('queued');
      expect(mockSsh.calls.length).toBe(sshCallsBeforeJob2);
    } finally {
      cloud.dispose();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));

test('插件变更遵循空闲自动重启、有任务等待完成，且连续队列插件只重启一次', async () =>
  withContinuousFixture(async (fixture) => {
    const repo1 = 'https://github.com/kijai/ComfyUI-KJNodes';
    const repo2 = 'https://github.com/rgthree/rgthree-comfy';
    const repo3 = 'https://github.com/city96/ComfyUI-GGUF';
    let remoteRunning = false;
    let restartCount = 0;

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/open/')) {
        res.end(
          JSON.stringify({
            code: 0,
            success: true,
            id: 'inst-restart',
            name: 'GPU Restart',
            status: 'running',
            web_url: `http://127.0.0.1:${(server.address() as any).port}`,
            ssh_domain: 'ssh.xiangong.test',
            ssh_port: 2222,
            ssh_user: 'root',
            password: 'secret',
          }),
        );
        return;
      }
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: {} }));
        return;
      }
      if (req.url === '/queue') {
        res.end(
          JSON.stringify({
            queue_running: remoteRunning ? [[1, 'busy-prompt']] : [],
            queue_pending: [],
          }),
        );
        return;
      }
      res.end('{}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;

    let releaseFirstPlugin!: () => void;
    const firstPluginGate = new Promise<void>((resolve) => {
      releaseFirstPlugin = resolve;
    });
    const mockSsh = createMockSsh(async (action, params) => {
      if (action === 'plugin') {
        if (params.repo === repo1) await firstPluginGate;
        return {
          changed: true,
          environment: {
            comfyDir: '/root/ComfyUI',
            pythonPath: '/opt/conda/bin/python',
            modelsDir: '/root/ComfyUI/models',
            customNodesDir: '/root/ComfyUI/custom_nodes',
            installedRepos: [String(params.repo).toLowerCase()],
            installedFolders: [],
            comfyRunning: true,
          },
        };
      }
      if (action === 'restartComfy') {
        restartCount += 1;
        return { restarted: true, port: 8188 };
      }
      return {};
    });

    const secrets = new EncryptedSecretStore(fixture.db, Buffer.alloc(32, 5));
    const settings = new SettingsService(fixture.db, fixture.root, secrets);
    const cloud = new CloudService(
      fixture.db,
      settings,
      secrets,
      () => {},
      (token) => new XiangongClient(token, url),
      async () => mockSsh.ssh,
    );
    try {
      const account = await cloud.savePlatformSettings({ name: '仙宫云', token: 'tk' });
      const service = await cloud.connect({
        accountId: account.id,
        instanceId: 'inst-restart',
        name: '仙宫 GPU',
        baseUrl: url,
        headers: [],
        autoShutdown: false,
      });

      // 场景 1：无任务时连续排队安装两个插件，仅在最后一个插件装完后统一重启一次。
      const first = cloud.changeComfyLibrary(service.id, {
        kind: 'plugin',
        repo: repo1,
        installed: true,
      });
      const second = cloud.changeComfyLibrary(service.id, {
        kind: 'plugin',
        repo: repo2,
        installed: true,
      });
      releaseFirstPlugin();
      const [firstRes, secondRes] = await Promise.all([first, second]);
      expect(firstRes.restarted).toBe(false);
      expect(secondRes.restarted).toBe(true);
      expect(restartCount).toBe(1);
      expect(cloud.comfyState(service.id).restartPending).toBe(false);

      // 场景 2：有任务正在运行时安装插件，不中断任务，标记待重启；任务结束后由 afterTick 自动重启。
      remoteRunning = true;
      const thirdRes = await cloud.changeComfyLibrary(service.id, {
        kind: 'plugin',
        repo: repo3,
        installed: true,
      });
      expect(thirdRes.restarted).toBe(false);
      expect(thirdRes.restartPending).toBe(true);
      expect(restartCount).toBe(1);
      expect(cloud.comfyState(service.id).restartPending).toBe(true);

      // 任务仍在运行期间，afterTick 保持等待，不重启。
      await cloud.afterTick();
      expect(restartCount).toBe(1);
      expect(cloud.comfyState(service.id).restartPending).toBe(true);

      // 任务完成后，afterTick 自动完成 ComfyUI 重启并清除挂起状态。
      remoteRunning = false;
      await cloud.afterTick();
      expect(restartCount).toBe(2);
      expect(cloud.comfyState(service.id).restartPending).toBe(false);
    } finally {
      cloud.dispose();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));

test('模型下载或插件管理进行中时，自动关机保持等待直至管理任务结束', async () =>
  withContinuousFixture(async (fixture) => {
    let shutdownCalls = 0;
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/open/')) {
        if (req.method === 'POST' && req.url.includes('shutdown')) {
          shutdownCalls += 1;
          req.resume();
          res.end(JSON.stringify({ code: 0, success: true }));
          return;
        }
        res.end(
          JSON.stringify({
            code: 0,
            success: true,
            id: 'inst-dl',
            name: 'GPU DL',
            status: 'running',
            web_url: `http://127.0.0.1:${(server.address() as any).port}`,
            ssh_domain: 'ssh.xiangong.test',
            ssh_port: 2222,
            ssh_user: 'root',
            password: 'secret',
          }),
        );
        return;
      }
      if (req.url === '/queue') {
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      res.end('{}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as any).port}`;

    let finishDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => {
      finishDownload = resolve;
    });
    const mockSsh = createMockSsh(async (action) => {
      if (action === 'models') {
        await downloadGate;
        return [{ size: 4096, reused: false }];
      }
      return {};
    });

    const secrets = new EncryptedSecretStore(fixture.db, Buffer.alloc(32, 6));
    const settings = new SettingsService(fixture.db, fixture.root, secrets);
    const cloud = new CloudService(
      fixture.db,
      settings,
      secrets,
      () => {},
      (token) => new XiangongClient(token, url),
      async () => mockSsh.ssh,
    );
    try {
      const account = await cloud.savePlatformSettings({ name: '仙宫云', token: 'tk' });
      const service = await cloud.connect({
        accountId: account.id,
        instanceId: 'inst-dl',
        name: '仙宫 GPU',
        baseUrl: url,
        headers: [],
        autoShutdown: false,
      });

      const downloadPromise = cloud.changeComfyLibrary(service.id, {
        kind: 'downloadModel',
        category: modelPresets[0].model.category,
        name: modelPresets[0].model.name,
      });
      await vi.waitFor(() => {
        expect(cloud.comfyState(service.id).downloadingModel).toBeTruthy();
      });

      await cloud.scheduleShutdown(service.id, true);
      await cloud.afterTick();
      expect(shutdownCalls).toBe(0);

      finishDownload();
      await downloadPromise;
      await cloud.afterTick();
      expect(shutdownCalls).toBe(1);
    } finally {
      cloud.dispose();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));
