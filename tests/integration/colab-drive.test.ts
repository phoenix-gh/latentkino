import { afterEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { ColabService } from '../../src/features/cloud/colab-service';
import * as sshModule from '../../src/features/cloud/colab-ssh';
import { authorizeColab } from '../../src/main/colab-auth';
import { DRIVE_FILE_SCOPE } from '../../src/shared/colab-permissions';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test.each(['OK', 'SERVICE_DISABLED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'])(
  'Drive 文件选择校验保留 Google 返回的原因：%s',
  async (reason) => {
    const localFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/token')
          ? Response.json({
              access_token: 'picker',
              refresh_token: 'drive-refresh',
              scope: DRIVE_FILE_SCOPE,
            })
          : reason === 'OK'
            ? Response.json({ user: { emailAddress: 'test@example.org' } })
            : Response.json({ error: { details: [{ reason }] } }, { status: 403 }),
      ),
    );
    const result = authorizeColab(
      { installed: { client_id: 'test.apps.googleusercontent.com', client_secret: 'fake' } },
      async (href) => {
        const request = new URL(href);
        expect(request.searchParams.get('scope')).toBe(DRIVE_FILE_SCOPE);
        expect(request.searchParams.get('trigger_onepick')).toBe('true');
        const callback = new URL(request.searchParams.get('redirect_uri')!);
        callback.searchParams.set('state', request.searchParams.get('state')!);
        callback.searchParams.set('code', 'picker-code');
        expect(request.searchParams.get('allow_folder_selection')).toBe('true');
        expect(request.searchParams.get('mimetypes')).toBe('application/vnd.google-apps.folder');
        expect(request.searchParams.has('allow_multiple')).toBe(false);
        callback.searchParams.set('picked_file_ids', 'project');
        await localFetch(callback);
      },
      undefined,
      true,
    );
    if (reason === 'OK') await expect(result).resolves.toMatchObject({ fileIds: ['project'] });
    else await expect(result).rejects.toThrow('Google Drive HTTP 403 · ' + reason);
  },
);
test.each([
  ['VARIANT_CPU', 'NONE', 'cpu'],
  ['VARIANT_GPU', 'T4', 'cuda'],
])('%s 快照上传中断可继续，按机型启动并检查队列后关机', async (variant, accelerator, device) => {
  const db = openDatabase(':memory:');
  const digest = '1'.repeat(32);
  const files = new Map<string, object>();
  const spec = { variant, accelerator, shape: 'SHAPE_STANDARD' };
  let sequence = 0;
  let releases = 0;
  let running = false;
  let failing = true;
  let builds = 0;
  let pendingId = '';
  const ssh = {
    onProgress: undefined as undefined | ((line: string) => void),
    alive: true,
    close: vi.fn(),
    tunnel: vi.fn(async () => 'http://127.0.0.1:31234'),
    stageSnapshot: vi.fn(),
    run: vi.fn(async (action: string, _params: Record<string, any> = {}) => {
      if (action === 'build') {
        builds++;
        return { md5: digest, size: 16 };
      }
      if (action === 'capture') return { md5: '2'.repeat(32), size: 24 };
      if (action === 'models') return _params.items.map(() => ({ size: 16, md5: digest }));
      if (action === 'upload' || action === 'uploadModel') {
        if (failing) throw Error('network');
        files.set(pendingId, {
          id: pendingId,
          name: action === 'upload' ? 'ComfyUI_bundle.tar.zst' : _params.model.name,
          md5Checksum: _params.md5,
          size: String(_params.size),
        });
      }
      if (action === 'environment') return { ready: true };
      if (action === 'idle') return { idle: !running };
      return {};
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/token'))
        return Response.json({ access_token: 'access', expires_in: 3600 });
      if (url.includes('/runtimespecs'))
        return Response.json({ runtimeSpecs: [{ key: spec, eligible: true }] });
      if (url.includes('requestId=')) return Response.json({ name: 'operations/test', done: true });
      if (init.method === 'DELETE') {
        releases++;
        return Response.json({});
      }
      if (url.includes('/runtimes/'))
        return Response.json({
          connectionInfo: { url: 'https://runtime.example', token: 'runtime' },
        });
      if (url.includes('generateIds')) return Response.json({ ids: ['id' + ++sequence] });
      if (url.includes('/files/project?'))
        return Response.json({
          id: 'project',
          name: '视频项目',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
          capabilities: { canAddChildren: true },
        });
      if (url.includes('/drive/v3/files?q=')) {
        const query = new URL(url).searchParams.get('q')!;
        const folder = query.match(/name = '([^']+)'/);
        if (folder) return Response.json({ files: [{ id: folder[1] }] });
        if (query.startsWith("'ComfyUI_Snapshot'") || query.startsWith("'vae'"))
          return Response.json({
            files: [...files.values()]
              .filter(
                (file) =>
                  'name' in file &&
                  file.name ===
                    (query.startsWith("'vae'") ? 'encoder.safetensors' : 'ComfyUI_bundle.tar.zst'),
              )
              .map((file) => ({
                ...file,
                mimeType: 'application/octet-stream',
                modifiedTime: '2026-01-01T00:00:00Z',
              })),
          });
        return Response.json({ files: [] });
      }
      if (url.includes('/upload/')) {
        const body = JSON.parse(String(init.body));
        expect(body.parents).toEqual([
          body.name === 'encoder.safetensors' ? 'vae' : 'ComfyUI_Snapshot',
        ]);
        pendingId = body.id;
        return Response.json(
          {},
          { headers: { Location: 'https://www.googleapis.com/upload/session' } },
        );
      }
      const file = files.get(new URL(url).pathname.split('/').pop()!);
      return file ? Response.json(file) : new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    service.connect({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    const selection = {
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'picker',
      email: 'test@example.org',
      fileIds: ['project'],
    };
    files.set('empty', {
      id: 'empty',
      name: 'ComfyUI_bundle.tar.zst',
      size: '0',
      md5Checksum: digest,
    });
    expect((await service.pick(selection)).snapshot).toBeUndefined();
    expect(service.state().workspace?.name).toBe('视频项目');
    service.select(spec);
    await service.update('start');
    await expect(service.workflow('build')).rejects.toThrow('上传并校验 Drive 快照失败');
    await expect(service.update('stop')).rejects.toThrow('快照');
    failing = false;
    const resumed = new ColabService(db, secrets);
    const state = await resumed.workflow('build');
    expect(state.snapshot?.id).toBe('id1');
    expect((await resumed.pick(selection)).snapshot?.id).toBe('id1');
    expect(resumed.state().logs.build.join('\n')).toContain('上传并校验 Drive 快照');
    expect(resumed.state().logs.build.at(-1)).toContain('执行完成');
    expect(resumed.state().logs.upgrade).toHaveLength(0);
    expect(builds).toBe(1);
    const repo = 'https://github.com/city96/ComfyUI-GGUF';
    let releaseInstall!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    ssh.run.mockResolvedValueOnce({ ready: true }).mockImplementationOnce(async () => {
      ssh.onProgress?.('Collecting test-dependency');
      await gate;
      return {};
    });
    const install = resumed.changeLibrary({ kind: 'plugin', repo: repo + '.git', installed: true });
    const skipped = resumed.changeLibrary({
      kind: 'plugin',
      repo: repo + '-skip',
      installed: true,
    });
    const next = resumed.changeLibrary({ kind: 'plugin', repo: repo + '-next', installed: true });
    await vi.waitFor(() =>
      expect(resumed.state().pluginJobs[0].lines.join(' ')).toContain('Collecting test-dependency'),
    );
    const jobs = resumed.state().pluginJobs;
    expect(jobs.map((job) => job.status)).toEqual(['running', 'queued', 'queued']);
    expect(() => resumed.cancelPlugin(jobs[0].id)).toThrow();
    resumed.cancelPlugin(jobs[1].id);
    expect(await skipped).toMatchObject({ cancelled: true });
    expect(ssh.run).not.toHaveBeenCalledWith(
      'plugin',
      expect.objectContaining({ repo: repo + '-skip' }),
    );
    releaseInstall();
    await Promise.all([install, next]);
    expect(resumed.state().pluginJobs.map((job) => job.status)).toEqual([
      'done',
      'cancelled',
      'done',
    ]);

    expect(ssh.run).toHaveBeenCalledWith('plugin', { kind: 'plugin', repo, installed: true });
    const model = {
      category: 'vae' as const,
      name: 'encoder.safetensors',
      url: 'https://example.org/encoder.safetensors',
      cache: true,
    };
    await resumed.changeLibrary({
      kind: 'model',
      model: { ...model, url: 'https://example.org/old-encoder.safetensors' },
    });
    await resumed.changeLibrary({ kind: 'registerModel', model });
    const secondModel = { ...model, name: 'second.safetensors', cache: false };
    await resumed.changeLibrary({ kind: 'model', model: secondModel });
    const beforeDownload = ssh.run.mock.calls.length;
    let releaseDownload!: () => void;
    const transferGate = new Promise<void>((resolve) => {
      releaseDownload = resolve;
    });
    ssh.run.mockImplementationOnce(async () => {
      await transferGate;
      return [{ size: 16, md5: digest }];
    });
    const downloadRequest = {
      kind: 'downloadModel' as const,
      category: model.category,
      name: model.name,
    };
    const download = resumed.changeLibrary(downloadRequest);
    const cancelName = 'minimax_h3_video_vae_int8_convrot.safetensors';
    const skippedDownload = resumed.changeLibrary({ ...downloadRequest, name: cancelName });
    const removePlugin = resumed.changeLibrary({
      kind: 'plugin',
      repo: repo + '-next',
      installed: false,
    });
    const failedDownload = expect(
      resumed.changeLibrary({ ...downloadRequest, name: 'missing.safetensors' }),
    ).rejects.toThrow('已移出列表');
    const nextDownload = resumed.changeLibrary({
      kind: 'downloadModel',
      category: secondModel.category,
      name: secondModel.name,
    });
    expect(resumed.state().downloadingModel).toBe('vae/encoder.safetensors');
    const queue = resumed.state();
    const [activeDownload, waitingDownload, missingDownload, lastDownload] = queue.modelJobs;
    const pluginRemoval = queue.pluginJobs.find((job) => job.status === 'queued')!;
    expect(queue.queuedJobIds).toEqual([
      waitingDownload.id,
      pluginRemoval.id,
      missingDownload.id,
      lastDownload.id,
    ]);
    await expect(resumed.changeLibrary(downloadRequest)).rejects.toThrow('已在下载队列');
    await expect(resumed.changeLibrary({ ...downloadRequest, name: cancelName })).rejects.toThrow(
      '已在下载队列',
    );
    await expect(
      resumed.changeLibrary({ kind: 'cancelModelDownload', id: activeDownload.id }),
    ).rejects.toThrow('已开始或结束');
    await resumed.changeLibrary({ kind: 'cancelModelDownload', id: waitingDownload.id });
    await expect(skippedDownload).resolves.toEqual({ applied: false, cancelled: true });
    expect(resumed.state().queuedJobIds).toEqual([
      pluginRemoval.id,
      missingDownload.id,
      lastDownload.id,
    ]);
    releaseDownload();
    await expect(download).resolves.toMatchObject({ applied: true });
    await Promise.all([removePlugin, failedDownload, nextDownload]);
    expect(resumed.state().downloadingModel).toBeUndefined();
    expect(resumed.state().modelJobs.map((job) => job.status)).toEqual([
      'done',
      'cancelled',
      'failed',
      'done',
    ]);
    expect(ssh.run.mock.calls.slice(beforeDownload).map(([action]) => action)).toEqual([
      'models',
      'uploadModel',
      'environment',
      'plugin',
      'models',
    ]);
    expect(ssh.run.mock.calls[beforeDownload][1]?.items).toEqual([{ model, file: undefined }]);
    expect(ssh.run.mock.calls.at(-1)?.[1]?.items).toEqual([
      { model: secondModel, file: undefined },
    ]);
    db.put('comfy_service', 'offline-local', { baseUrl: 'http://localhost:18188', enabled: false });
    await resumed.workflow('start');
    expect(ssh.tunnel).toHaveBeenCalledWith(undefined, new Set([8188, 18188]), null);
    await expect(resumed.setTunnelPort(18188)).rejects.toThrow('预留');
    ssh.tunnel.mockRejectedValueOnce(new Error('端口被占用'));
    await expect(resumed.setTunnelPort(19190)).rejects.toThrow('端口被占用');
    expect(resumed.state()).toMatchObject({ tunnelPort: null, localUrl: 'http://127.0.0.1:31234' });
    ssh.tunnel.mockResolvedValue('http://127.0.0.1:19190');
    await expect(resumed.setTunnelPort(19190)).resolves.toMatchObject({
      tunnelPort: 19190,
      localUrl: 'http://127.0.0.1:19190',
    });
    expect(ssh.run).toHaveBeenCalledWith('uploadModel', expect.objectContaining({ model }));
    await resumed.changeLibrary({ kind: 'plugin', repo, installed: false });
    const callsBeforeStart = ssh.run.mock.calls.length;
    expect((await resumed.workflow('start')).localUrl).toContain('127.0.0.1');
    expect(ssh.run).toHaveBeenCalledWith('start', expect.objectContaining({ device }));
    // 前序已下载就绪的模型在当前运行时不再重复检测和下载。
    expect(ssh.run.mock.calls.slice(callsBeforeStart).some(([action]) => action === 'models')).toBe(
      false,
    );
    expect(ssh.run.mock.calls.filter(([action]) => action === 'uploadModel')).toHaveLength(1);
    const previousCalls = ssh.run.mock.calls.length;
    failing = true;
    await expect(resumed.workflow('capture')).rejects.toThrow();
    expect(resumed.state().snapshot?.id).toBe('id1');
    await expect(resumed.workflow('upgrade')).rejects.toThrow('重试「更新快照」');
    failing = false;
    const captured = await resumed.workflow('capture');
    expect(captured.snapshot).toMatchObject({ id: 'id3', size: '24', md5Checksum: '2'.repeat(32) });
    expect(ssh.run.mock.calls.slice(previousCalls).map(([action]) => action)).toEqual([
      'capture',
      'upload',
      'upload',
    ]);
    expect(captured.logs.capture.at(-1)).toContain('执行完成');
    running = true;
    await expect(resumed.update('stop')).rejects.toThrow('排队');
    running = false;
    failing = true;
    expect((await resumed.update('stop')).phase).toBe('off');
    expect(resumed.state().tunnelPort).toBe(19190);
    await expect(resumed.setTunnelPort(65536)).rejects.toThrow('65535');
    await expect(resumed.setTunnelPort(null)).resolves.toMatchObject({ tunnelPort: null });
    expect(releases).toBe(1);
    expect(sequence).toBe(3);
    expect(ssh.run.mock.calls.some(([action]) => action === 'outputs')).toBe(false);
    expect(resumed.state().snapshot?.id).toBe('id3');
  } finally {
    db.close();
  }
});

test('Drive 选择器刷新令牌失效时自动回退主账号中转，401 自动刷新令牌重试', async () => {
  const db = openDatabase(':memory:');
  const digest = '3'.repeat(32);
  const spec = { variant: 'VARIANT_CPU', accelerator: 'NONE', shape: 'SHAPE_STANDARD' };
  let accountTokenCount = 0;
  let forceFirstDrive401 = true;
  const ssh = {
    onProgress: undefined as undefined | ((line: string) => void),
    alive: true,
    close: vi.fn(),
    tunnel: vi.fn(async () => 'http://127.0.0.1:31234'),
    stageSnapshot: vi.fn(async () => {}),
    run: vi.fn(async (action: string) => {
      if (action === 'environment') return { ready: false };
      return {};
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/token')) {
        const params = new URLSearchParams(String(init.body));
        if (params.get('refresh_token') === 'expired-picker') {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        accountTokenCount += 1;
        return Response.json({
          access_token: 'account-token-' + accountTokenCount,
          expires_in: 3600,
          refresh_token: accountTokenCount === 1 ? 'rotated-account-refresh' : undefined,
        });
      }
      if (url.includes('/runtimespecs')) {
        return Response.json({ runtimeSpecs: [{ key: spec, eligible: true }] });
      }
      if (url.includes('requestId=')) {
        return Response.json({ name: 'operations/test', done: true });
      }
      if (url.includes('/runtimes/')) {
        return Response.json({
          connectionInfo: { url: 'https://runtime.example', token: 'runtime' },
        });
      }
      if (url.includes('/files/project?')) {
        return Response.json({
          id: 'project',
          name: '视频项目',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
          capabilities: { canAddChildren: true },
        });
      }
      if (url.includes('/drive/v3/files?q=')) {
        if (forceFirstDrive401) {
          forceFirstDrive401 = false;
          return new Response(null, { status: 401 });
        }
        const query = new URL(url).searchParams.get('q')!;
        const folder = query.match(/name = '([^']+)'/);
        if (folder) return Response.json({ files: [{ id: folder[1] }] });
        return Response.json({
          files: [
            {
              id: 'snap1',
              name: 'ComfyUI_bundle.tar.zst',
              mimeType: 'application/octet-stream',
              size: '16',
              md5Checksum: digest,
              modifiedTime: '2026-01-01T00:00:00Z',
            },
          ],
        });
      }
      if (url.includes('/files/snap1?alt=media')) {
        return new Response('snapshot-bytes');
      }
      return new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    service.connect({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    await service.pick({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'expired-picker',
      email: 'test@example.org',
      fileIds: ['project'],
    });
    // 确认首次 401 触发了令牌强制刷新，且轮换后的 refresh_token 已持久化。
    expect(accountTokenCount).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(secrets.get('colab-account')!).refresh_token).toBe('rotated-account-refresh');
    service.select(spec);
    await service.update('start');
    // 选择器 refresh_token 返回 invalid_grant 时不中断自动启动，清理失效选择器凭据并自动切换主账号令牌直连 Drive。
    await vi.waitFor(() => {
      expect(service.state().localUrl).toBe('http://127.0.0.1:31234');
      expect(service.state().task).toBeUndefined();
    });
    expect(ssh.stageSnapshot).not.toHaveBeenCalled();
    expect(ssh.run).toHaveBeenCalledWith(
      'prepareStart',
      expect.objectContaining({ driveToken: expect.stringMatching(/^account-token-/) }),
    );
    expect(secrets.get('colab-drive-picker')).toBe('');
    expect(service.state().logs.start.join('\n')).toContain('已自动切换为主账号令牌直连 Drive');
  } finally {
    db.close();
  }
});

test('手动点击开机在已有快照时自动启动 ComfyUI 并连接本地隧道', async () => {
  const db = openDatabase(':memory:');
  const digest = '4'.repeat(32);
  const spec = { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' };
  const ssh = {
    onProgress: undefined as undefined | ((line: string) => void),
    alive: true,
    close: vi.fn(),
    tunnel: vi.fn(async () => 'http://127.0.0.1:31234'),
    stageSnapshot: vi.fn(async () => {}),
    run: vi.fn(async (action: string) => {
      if (action === 'environment') return { ready: true };
      return {};
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'access', expires_in: 3600 });
      }
      if (url.includes('/runtimespecs')) {
        return Response.json({ runtimeSpecs: [{ key: spec, eligible: true }] });
      }
      if (url.includes('requestId=')) {
        return Response.json({ name: 'operations/manual-boot', done: false });
      }
      if (url.includes('operations/manual-boot')) {
        return Response.json({ name: 'operations/manual-boot', done: true });
      }
      if (url.includes('/runtimes/')) {
        return Response.json({
          connectionInfo: { url: 'https://runtime.example', token: 'runtime' },
        });
      }
      if (url.includes('/files/project?')) {
        return Response.json({
          id: 'project',
          name: '视频项目',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
          capabilities: { canAddChildren: true },
        });
      }
      if (url.includes('/drive/v3/files?q=')) {
        const query = new URL(url).searchParams.get('q')!;
        const folder = query.match(/name = '([^']+)'/);
        if (folder) return Response.json({ files: [{ id: folder[1] }] });
        return Response.json({
          files: [
            {
              id: 'snap1',
              name: 'ComfyUI_bundle.tar.zst',
              mimeType: 'application/octet-stream',
              size: '16',
              md5Checksum: digest,
              modifiedTime: '2026-01-01T00:00:00Z',
            },
          ],
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    service.connect({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    await service.pick({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'picker',
      email: 'test@example.org',
      fileIds: ['project'],
    });
    service.select(spec);
    expect((await service.update('start')).phase).toBe('starting');
    // 异步开机完成后应自动触发 ComfyUI 启动与隧道连接。
    await service.update('refresh');
    await vi.waitFor(() => {
      expect(service.state().localUrl).toBe('http://127.0.0.1:31234');
      expect(service.state().task).toBeUndefined();
    });
    expect(ssh.run).toHaveBeenCalledWith('prepareStart', expect.anything());
    expect(ssh.run).toHaveBeenCalledWith('start', { device: 'cuda' });
  } finally {
    db.close();
  }
});

test('首次连接 Google 账号时自动在根目录创建并绑定默认 Drive 工作目录', async () => {
  const db = openDatabase(':memory:');
  const createdFolders: Array<{ name: string; parents: string[] }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'access', expires_in: 3600 });
      }
      if (url.includes('/drive/v3/files?q=')) {
        return Response.json({ files: [] });
      }
      if (url.includes('/drive/v3/files?fields=id') && init.method === 'POST') {
        const body = JSON.parse(String(init.body));
        createdFolders.push({ name: body.name, parents: body.parents });
        return Response.json({ id: 'folder-' + createdFolders.length });
      }
      return new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    const state = await service.connectAndPrepareWorkspace({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    expect(state.workspace).toEqual({ id: 'folder-1', name: 'MVS-ComfyUI' });
    expect(createdFolders).toEqual([
      { name: 'MVS-ComfyUI', parents: ['root'] },
      { name: 'ComfyUI_Snapshot', parents: ['folder-1'] },
    ]);
  } finally {
    db.close();
  }
});

test('手动开机先启动 ComfyUI 再逐个排队下载模型，任务到来优先并发补齐并记住就绪工作流', async () => {
  const db = openDatabase(':memory:');
  const digest = '5'.repeat(32);
  const spec = { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' };
  const modelA = {
    category: 'vae' as const,
    name: 'startup-a.safetensors',
    url: 'https://example.org/a.safetensors',
    cache: false,
  };
  const modelB = {
    category: 'vae' as const,
    name: 'workflow-b.safetensors',
    url: 'https://example.org/b.safetensors',
    cache: false,
  };
  const modelC = {
    category: 'vae' as const,
    name: 'workflow-c.safetensors',
    url: 'https://example.org/c.safetensors',
    cache: false,
  };
  let releaseFirstStartupModel!: () => void;
  const firstModelGate = new Promise<void>((resolve) => {
    releaseFirstStartupModel = resolve;
  });
  let firstStartupModelStarted!: () => void;
  const firstModelEntered = new Promise<void>((resolve) => {
    firstStartupModelStarted = resolve;
  });
  const modelBatches: string[][] = [];
  const ssh = {
    onProgress: undefined as undefined | ((line: string) => void),
    alive: true,
    close: vi.fn(),
    tunnel: vi.fn(async () => 'http://127.0.0.1:31234'),
    stageSnapshot: vi.fn(async () => {}),
    run: vi.fn(async (action: string, params: Record<string, any> = {}) => {
      if (action === 'environment' || action === 'runtimeReady') return { ready: true };
      if (action === 'models') {
        const names = params.items.map((entry: { model: { name: string } }) => entry.model.name);
        modelBatches.push(names);
        if (names.length === 1 && names[0] === modelA.name) {
          firstStartupModelStarted();
          await firstModelGate;
        }
        return params.items.map(() => ({ size: 16, md5: digest }));
      }
      return {};
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'access', expires_in: 3600 });
      }
      if (url.includes('/runtimespecs')) {
        return Response.json({ runtimeSpecs: [{ key: spec, eligible: true }] });
      }
      if (url.includes('requestId=')) {
        return Response.json({ name: 'operations/boot', done: true });
      }
      if (url.includes('/runtimes/')) {
        return Response.json({
          connectionInfo: { url: 'https://runtime.example', token: 'runtime' },
        });
      }
      if (url.includes('/files/project?')) {
        return Response.json({
          id: 'project',
          name: '视频项目',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
          capabilities: { canAddChildren: true },
        });
      }
      if (url.includes('/drive/v3/files?q=')) {
        const query = new URL(url).searchParams.get('q')!;
        const folder = query.match(/name = '([^']+)'/);
        if (folder) return Response.json({ files: [{ id: folder[1] }] });
        if (query.startsWith("'ComfyUI_Snapshot'")) {
          return Response.json({
            files: [
              {
                id: 'snap1',
                name: 'ComfyUI_bundle.tar.zst',
                mimeType: 'application/octet-stream',
                size: '16',
                md5Checksum: digest,
                modifiedTime: '2026-01-01T00:00:00Z',
              },
            ],
          });
        }
        return Response.json({ files: [] });
      }
      return new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    service.connect({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    await service.pick({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'picker',
      email: 'test@example.org',
      fileIds: ['project'],
    });
    await service.changeLibrary({ kind: 'model', model: modelA });
    await service.changeLibrary({ kind: 'model', model: modelB });
    await service.changeLibrary({ kind: 'model', model: modelC });
    service.select(spec);

    // 手动开机后自动先启动 ComfyUI 与隧道，再后台逐个排队下载开机模型。
    await service.update('start');
    await firstModelEntered;
    expect(service.state().localUrl).toBe('http://127.0.0.1:31234');
    expect(modelBatches).toEqual([[modelA.name]]);

    // 任务进来需要 modelB + modelC，抢占到最高优先级并在一次调用中并发下载。
    const firstPrep = service.prepareGeneration({
      jobId: 'job-1',
      dependencies: [
        { category: 'vae', name: modelB.name },
        { category: 'vae', name: modelC.name },
      ],
      active: () => true,
    });
    expect(firstPrep.status).toBe('waiting_service');
    releaseFirstStartupModel();

    await vi.waitFor(() => {
      const result = service.prepareGeneration({
        jobId: 'job-1',
        dependencies: [
          { category: 'vae', name: modelB.name },
          { category: 'vae', name: modelC.name },
        ],
        active: () => true,
      });
      expect(result.status).toBe('ready');
    });
    expect(modelBatches).toEqual([[modelA.name], [modelB.name, modelC.name]]);

    // 同工作流的第二个任务直接命中就绪缓存，不再发起任何 SSH 检测或下载。
    const callsBeforeSecondJob = ssh.run.mock.calls.length;
    const secondPrep = service.prepareGeneration({
      jobId: 'job-2',
      dependencies: [
        { category: 'vae', name: modelB.name },
        { category: 'vae', name: modelC.name },
      ],
      active: () => true,
    });
    expect(secondPrep).toEqual({ status: 'ready', runtimeId: service.state().runtimeId });
    expect(ssh.run.mock.calls.length).toBe(callsBeforeSecondJob);
  } finally {
    db.close();
  }
});

test('环境恢复启动进行中允许直接关机并释放实例', async () => {
  const db = openDatabase(':memory:');
  const digest = '6'.repeat(32);
  const spec = { variant: 'VARIANT_GPU', accelerator: 'T4', shape: 'SHAPE_STANDARD' };
  let releasePrepareStart!: () => void;
  const prepareStartGate = new Promise<void>((resolve) => {
    releasePrepareStart = resolve;
  });
  let prepareStartEntered!: () => void;
  const enteredPrepareStart = new Promise<void>((resolve) => {
    prepareStartEntered = resolve;
  });
  let deleted = false;
  const ssh = {
    onProgress: undefined as undefined | ((line: string) => void),
    alive: true,
    close: vi.fn(() => {
      ssh.alive = false;
      releasePrepareStart();
    }),
    tunnel: vi.fn(async () => 'http://127.0.0.1:31234'),
    stageSnapshot: vi.fn(async () => {}),
    run: vi.fn(async (action: string) => {
      if (action === 'prepareStart') {
        prepareStartEntered();
        await prepareStartGate;
        throw new Error('SSH 已断开');
      }
      return {};
    }),
  };
  vi.spyOn(sshModule, 'connectColabSsh').mockResolvedValue(ssh as unknown as sshModule.ColabSsh);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'access', expires_in: 3600 });
      }
      if (url.includes('/runtimespecs')) {
        return Response.json({ runtimeSpecs: [{ key: spec, eligible: true }] });
      }
      if (url.includes('requestId=')) {
        return Response.json({ name: 'operations/boot', done: true });
      }
      if (init.method === 'DELETE') {
        deleted = true;
        return Response.json({});
      }
      if (url.includes('/runtimes/')) {
        return Response.json({
          connectionInfo: { url: 'https://runtime.example', token: 'runtime' },
        });
      }
      if (url.includes('/files/project?')) {
        return Response.json({
          id: 'project',
          name: '视频项目',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
          capabilities: { canAddChildren: true },
        });
      }
      if (url.includes('/drive/v3/files?q=')) {
        const query = new URL(url).searchParams.get('q')!;
        const folder = query.match(/name = '([^']+)'/);
        if (folder) return Response.json({ files: [{ id: folder[1] }] });
        if (query.startsWith("'ComfyUI_Snapshot'")) {
          return Response.json({
            files: [
              {
                id: 'snap1',
                name: 'ComfyUI_bundle.tar.zst',
                mimeType: 'application/octet-stream',
                size: '16',
                md5Checksum: digest,
                modifiedTime: '2026-01-01T00:00:00Z',
              },
            ],
          });
        }
        return Response.json({ files: [] });
      }
      return new Response(null, { status: 404 });
    }),
  );
  try {
    const secrets = new EncryptedSecretStore(db, Buffer.alloc(32));
    const service = new ColabService(db, secrets);
    service.connect({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'colab',
      email: 'test@example.org',
      sub: 'user',
      driveGranted: true,
    });
    await service.pick({
      client_id: 'app',
      client_secret: 'fake',
      refresh_token: 'picker',
      email: 'test@example.org',
      fileIds: ['project'],
    });
    service.select(spec);
    await service.update('start');
    await enteredPrepareStart;
    expect(service.state().task).toBe('恢复环境并启动');
    const stopped = await service.update('stop');
    expect(stopped.phase).toBe('off');
    expect(deleted).toBe(true);
    expect(ssh.close).toHaveBeenCalled();
  } finally {
    db.close();
  }
});
