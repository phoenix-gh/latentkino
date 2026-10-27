import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDevelopmentRuntime } from '../../scripts/development/runtime.mjs';

const temporaryDirectories: string[] = [];

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'mk-development-runtime-'));
  temporaryDirectories.push(directory);
  return directory;
}

function createViteFixture() {
  const server = {
    listen: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const watchers: any[] = [];
  const viteApi = {
    createServer: vi.fn(async (_options: any) => server),
    build: vi.fn(async (options: any) => {
      const watcher = Object.assign(new EventEmitter(), { close: vi.fn(async () => {}) });
      watchers.push(watcher);
      const notification = options.plugins.at(-1);
      notification.buildStart();
      notification.buildEnd();
      notification.closeBundle();
      return watcher;
    }),
  };
  return { server, watchers, viteApi };
}

describe('development Vite runtime', () => {
  afterEach(async () => {
    for (const directory of temporaryDirectories.splice(0)) {
      if (!resolve(directory).startsWith(resolve(tmpdir()) + sep + 'mk-development-runtime-'))
        throw new Error('测试目录超出临时目录范围。');
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fails on a busy renderer port before altering existing application bundles', async () => {
    const projectRoot = await fixture();
    const buildDirectory = join(projectRoot, '.vite', 'build');
    await mkdir(buildDirectory, { recursive: true });
    await writeFile(join(buildDirectory, 'main.cjs'), 'existing application');
    const vite = createViteFixture();
    vite.server.listen.mockRejectedValue(new Error('Port 5173 is already in use'));
    const runtime = createDevelopmentRuntime({
      projectRoot,
      viteApi: vite.viteApi,
      checkPortAvailability: async () => {},
    });
    await expect(runtime.initialize()).rejects.toThrow('already in use');
    expect(vite.viteApi.build).not.toHaveBeenCalled();
    expect(await readFile(join(buildDirectory, 'main.cjs'), 'utf8')).toBe('existing application');
    expect(vite.server.close).toHaveBeenCalledOnce();
  });

  it('starts all watched targets with consistent definitions and keeps the Vite server alive', async () => {
    const projectRoot = await fixture();
    const vite = createViteFixture();
    const onBuildStart = vi.fn();
    const onBuildComplete = vi.fn();
    const runtime = createDevelopmentRuntime({
      projectRoot,
      port: 5201,
      cacheDirectory: join(projectRoot, '.cache', 'test-dependencies'),
      viteApi: vite.viteApi,
      forceDependencies: true,
      onBuildStart,
      onBuildComplete,
      checkPortAvailability: async () => {},
    });
    await runtime.initialize();
    expect(runtime.rendererUrl).toBe('http://127.0.0.1:5201/');
    expect(vite.viteApi.createServer).toHaveBeenCalledWith(
      expect.objectContaining({
        root: join(projectRoot, 'src', 'renderer'),
        server: expect.objectContaining({ host: '127.0.0.1', port: 5201, strictPort: true }),
        optimizeDeps: expect.objectContaining({ force: true }),
      }),
    );
    expect(onBuildStart.mock.calls.map(([target]) => target)).toEqual([
      'main',
      'preload',
      'runner',
    ]);
    expect(onBuildComplete).toHaveBeenCalledTimes(3);
    for (const [options] of vite.viteApi.build.mock.calls) {
      expect(options.define.MAIN_WINDOW_VITE_DEV_SERVER_URL).toBe('"http://127.0.0.1:5201/"');
      expect(options.build.emptyOutDir).toBe(false);
      expect(options.build.watch).toEqual(expect.any(Object));
    }
    expect(vite.server.close).not.toHaveBeenCalled();
    await runtime.close();
    expect(vite.server.close).toHaveBeenCalledOnce();
    for (const watcher of vite.watchers) expect(watcher.close).toHaveBeenCalledOnce();
  });

  it('spawns Electron with its own IPC channel while retaining isolated data and test settings', async () => {
    const projectRoot = await fixture();
    const vite = createViteFixture();
    const spawnProcess = vi.fn(() => new EventEmitter());
    const runtime = createDevelopmentRuntime({
      projectRoot,
      viteApi: vite.viteApi,
      electronPath: 'electron-test.exe',
      spawnProcess,
      checkPortAvailability: async () => {},
      environment: {
        MK_STUDIO_DATA: 'fixture-data',
        MK_STUDIO_TEST: '1',
        ELECTRON_RUN_AS_NODE: '1',
      },
    });
    await runtime.initialize();
    runtime.launchApplication();
    const launch = spawnProcess.mock.calls[0] as unknown as [string, string[], any];
    expect(launch[0]).toBe('electron-test.exe');
    expect(launch[1]).toEqual([projectRoot]);
    expect(launch[2]).toMatchObject({
      cwd: projectRoot,
      windowsHide: false,
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { MK_STUDIO_DATA: 'fixture-data', MK_STUDIO_TEST: '1', MK_STUDIO_DEV_MANAGED: '1' },
    });
    expect(launch[2].env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    await runtime.close();
  });

  it('rejects an IPv6-only listener before creating Vite or replacing old bundles', async () => {
    const projectRoot = await fixture();
    const buildDirectory = join(projectRoot, '.vite', 'build');
    await mkdir(buildDirectory, { recursive: true });
    await writeFile(join(buildDirectory, 'main.cjs'), 'existing application');
    const listener = createServer();
    await new Promise<void>((resolveListening, reject) => {
      listener.once('error', reject);
      listener.listen({ host: '::1', port: 0, ipv6Only: true }, resolveListening);
    });
    try {
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('没有取得 IPv6 测试端口。');
      const vite = createViteFixture();
      const runtime = createDevelopmentRuntime({
        projectRoot,
        port: address.port,
        viteApi: vite.viteApi,
      });
      await expect(runtime.initialize()).rejects.toThrow('已由现有服务使用');
      expect(vite.viteApi.createServer).not.toHaveBeenCalled();
      expect(await readFile(join(buildDirectory, 'main.cjs'), 'utf8')).toBe('existing application');
    } finally {
      await new Promise<void>((resolveClosed, reject) => {
        listener.close((error) => (error ? reject(error) : resolveClosed()));
      });
    }
  });

  it('enables a loopback debug endpoint only for an explicitly selected valid port', async () => {
    const projectRoot = await fixture();
    const vite = createViteFixture();
    const spawnProcess = vi.fn(() => new EventEmitter());
    const runtime = createDevelopmentRuntime({
      projectRoot,
      viteApi: vite.viteApi,
      spawnProcess,
      electronPath: 'electron-test.exe',
      checkPortAvailability: async () => {},
      environment: { MK_STUDIO_DEV_DEBUG_PORT: '9321' },
    });
    await runtime.initialize();
    runtime.launchApplication();
    const launch = spawnProcess.mock.calls[0] as unknown as [string, string[], any];
    expect(launch[1]).toEqual([
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9321',
      projectRoot,
    ]);
    expect(() =>
      createDevelopmentRuntime({ projectRoot, environment: { MK_STUDIO_DEV_DEBUG_PORT: '0' } }),
    ).toThrow('调试端口');
    await runtime.close();
  });

  it('closes a late initial watcher and never starts later targets after cancellation', async () => {
    const projectRoot = await fixture();
    const vite = createViteFixture();
    let finishBuild!: () => void;
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn(async () => {}) });
    vite.viteApi.build.mockImplementationOnce(async (options: any) => {
      const notification = options.plugins.at(-1);
      notification.buildStart();
      await new Promise<void>((resolve) => (finishBuild = resolve));
      notification.buildEnd();
      notification.closeBundle();
      return watcher;
    });
    const runtime = createDevelopmentRuntime({
      projectRoot,
      viteApi: vite.viteApi,
      checkPortAvailability: async () => {},
    });
    const initialized = runtime.initialize();
    await vi.waitFor(() => expect(vite.viteApi.build).toHaveBeenCalledOnce());
    const closed = runtime.close();
    finishBuild();
    await expect(initialized).rejects.toThrow('已取消');
    await closed;
    expect(watcher.close).toHaveBeenCalledOnce();
    expect(vite.viteApi.build).toHaveBeenCalledOnce();
    expect(vite.server.close).toHaveBeenCalledOnce();
  });
});
