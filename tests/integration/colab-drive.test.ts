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
    expect((await resumed.workflow('start')).localUrl).toContain('127.0.0.1');
    expect(ssh.run).toHaveBeenCalledWith('start', expect.objectContaining({ device }));
    expect(ssh.run).toHaveBeenCalledWith(
      'models',
      expect.objectContaining({
        items: [
          { model, file: expect.objectContaining({ id: 'id2' }) },
          { model: secondModel, file: undefined },
        ],
      }),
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
