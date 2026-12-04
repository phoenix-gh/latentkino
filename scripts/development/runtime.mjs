import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { builtinModules } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createConnection } from 'node:net';

const targetNames = ['main', 'preload', 'runner'];

/** localhost 可能只占用 IPv6；同时检查两种回环地址，避免另开服务后覆盖旧会话的 bundle。 */
export async function assertDevelopmentPortAvailable(port) {
  const occupied = await Promise.all(
    ['127.0.0.1', '::1'].map(
      (host) =>
        new Promise((resolve, reject) => {
          const socket = createConnection({ host, port });
          socket.once('connect', () => {
            socket.destroy();
            resolve(true);
          });
          socket.once('error', (error) => {
            socket.destroy();
            if (
              [
                'ECONNREFUSED',
                'EADDRNOTAVAIL',
                'EAFNOSUPPORT',
                'ENETUNREACH',
                'EHOSTUNREACH',
              ].includes(error.code)
            )
              resolve(false);
            else reject(new Error(`无法确认开发端口 ${port} 是否可用：${error.message}`));
          });
          socket.setTimeout(750, () => {
            socket.destroy();
            reject(new Error(`开发端口 ${port} 检查超时，未启动新会话。`));
          });
        }),
    ),
  );
  if (occupied.some(Boolean))
    throw new Error(`开发端口 ${port} 已由现有服务使用，请先正常退出旧开发会话；未修改应用构建。`);
}

/** 开发构建和服务器只由这一层创建；服务端口确认可用后才生成应用产物。 */
export function createDevelopmentRuntime({
  projectRoot,
  port = 5173,
  cacheDirectory = join(projectRoot, '.cache', 'development', 'vite-cache'),
  environment = process.env,
  forceDependencies = false,
  onBuildStart = () => {},
  onBuildComplete = () => {},
  onBuildError = () => {},
  electronPath,
  spawnProcess = spawn,
  viteApi,
  checkPortAvailability = assertDevelopmentPortAvailable,
}) {
  const rendererUrl = `http://127.0.0.1:${port}/`;
  const debugPort =
    environment.MK_STUDIO_DEV_DEBUG_PORT === undefined
      ? null
      : Number(environment.MK_STUDIO_DEV_DEBUG_PORT);
  if (
    debugPort !== null &&
    (!Number.isSafeInteger(debugPort) || debugPort < 1 || debugPort > 65535)
  )
    throw new Error('开发调试端口必须是 1 至 65535 的整数。');
  const buildDirectory = join(projectRoot, '.vite', 'build');
  const watchers = [];
  /** 各构建目标上一次产物的摘要，用来判断重新构建后内容是否真的变了。 */
  const bundleDigests = new Map();
  let server = null;
  let initialized = false;
  let initializationPromise = null;
  let closed = false;
  let rejectClosed;
  const closedSignal = new Promise((_resolve, reject) => {
    rejectClosed = reject;
  });
  void closedSignal.catch(() => {});

  function checkNotClosed() {
    if (closed) throw new Error('开发启动已取消。');
  }

  async function watchTarget(vite, name) {
    checkNotClosed();
    let initialResolve;
    let initialReject;
    let failed = false;
    let changed = true;
    const firstBuild = new Promise((resolve, reject) => {
      initialResolve = resolve;
      initialReject = reject;
    });
    const notification = {
      name: `mk-studio-development-${name}`,
      buildStart() {
        failed = false;
        changed = true;
        if (!closed) onBuildStart(name);
      },
      buildEnd(error) {
        if (!error) return;
        failed = true;
        if (!closed) onBuildError(name, error);
        initialReject(error);
      },
      writeBundle(_options, bundle) {
        // 只比较代码本身；sourcemap 不影响运行，改注释等不改变产物时就不必重启。
        const chunk = bundle[`${name}.cjs`];
        if (!chunk || chunk.type !== 'chunk') return;
        const digest = createHash('sha256').update(chunk.code).digest('hex');
        changed = bundleDigests.get(name) !== digest;
        bundleDigests.set(name, digest);
      },
      closeBundle() {
        if (failed) return;
        if (!closed) onBuildComplete(name, { changed });
        initialResolve();
      },
    };
    // 先挂拒绝处理，再创建 watcher，避免第一次构建同步失败形成未处理拒绝。
    void firstBuild.catch(() => {});
    const watcher = await vite.build({
      configFile: join(projectRoot, `vite.${name}.config.mts`),
      root: projectRoot,
      mode: 'development',
      define: {
        MAIN_WINDOW_VITE_DEV_SERVER_URL: JSON.stringify(rendererUrl),
        MAIN_WINDOW_VITE_NAME: JSON.stringify('main_window'),
      },
      plugins: [notification],
      build: {
        outDir: buildDirectory,
        emptyOutDir: false,
        watch: { exclude: '**/.git/**' },
        minify: false,
        sourcemap: true,
        lib: {
          entry: join(projectRoot, 'src', `${name}.ts`),
          formats: ['cjs'],
          fileName: () => `${name}.cjs`,
        },
        rollupOptions: {
          external: [
            'electron',
            'electron-updater',
            'builder-util-runtime',
            ...builtinModules,
            ...builtinModules.map((name) => `node:${name}`),
          ],
        },
      },
    });
    if (closed) {
      await watcher.close();
      checkNotClosed();
    }
    watchers.push(watcher);
    await Promise.race([firstBuild, closedSignal]);
  }

  async function initializeRuntime() {
    try {
      checkNotClosed();
      await checkPortAvailability(port);
      checkNotClosed();
      const vite = viteApi ?? (await import('vite'));
      checkNotClosed();
      server = await vite.createServer({
        configFile: join(projectRoot, 'vite.renderer.config.ts'),
        root: join(projectRoot, 'src', 'renderer'),
        cacheDir: cacheDirectory,
        clearScreen: false,
        optimizeDeps: { force: forceDependencies },
        server: { host: '127.0.0.1', port, strictPort: true },
      });
      checkNotClosed();
      await server.listen();
      checkNotClosed();
      await mkdir(buildDirectory, { recursive: true });
      checkNotClosed();
      // 同目录的三个 bundle 串行建立初始版本，避免一个入口完成时误用另一个入口的旧文件。
      for (const name of targetNames) await watchTarget(vite, name);
      initialized = true;
    } catch (error) {
      closed = true;
      initialized = false;
      await closeResources();
      throw error;
    }
  }

  function initialize() {
    initializationPromise ??= initializeRuntime();
    return initializationPromise;
  }

  function launchApplication() {
    if (!initialized) throw new Error('开发构建尚未完成，未启动 Electron。');
    const require = createRequire(import.meta.url);
    const executable = electronPath ?? require('electron');
    const childEnvironment = {
      ...environment,
      MK_STUDIO_DEV_MANAGED: '1',
    };
    delete childEnvironment.ELECTRON_RUN_AS_NODE;
    // 仅显式诊断时开放本机调试端口，普通开发启动不创建远程调试入口。
    const arguments_ = debugPort
      ? [
          '--remote-debugging-address=127.0.0.1',
          `--remote-debugging-port=${debugPort}`,
          projectRoot,
        ]
      : [projectRoot];
    return spawnProcess(executable, arguments_, {
      cwd: projectRoot,
      env: childEnvironment,
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      // Electron 是需要显示窗口的 GUI 进程；隐藏辅助控制台由外层 PowerShell 负责。
      windowsHide: false,
    });
  }

  async function closeResources() {
    const previous = server;
    server = null;
    // 关闭 watcher 后才关闭资源服务，确保退出后的后台构建不再写入应用目录。
    await Promise.all(watchers.splice(0).map((watcher) => watcher.close()));
    if (previous) await previous.close();
  }

  async function close() {
    closed = true;
    initialized = false;
    rejectClosed(new Error('开发启动已取消。'));
    await closeResources();
    // 迟到的 createServer/build 结果仍由初始化路径回收，不能在 close 后留下新 watcher。
    if (initializationPromise) await initializationPromise.catch(() => {});
    await closeResources();
  }

  return { rendererUrl, initialize, launchApplication, close };
}
