import { randomBytes } from 'node:crypto';
import { watch } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { createDevelopmentLifecycle } from './development/lifecycle.mjs';
import { createDevelopmentRuntime } from './development/runtime.mjs';
import { claimDevelopmentSession, createDevelopmentControlServer } from './development/session.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const configurationFiles = new Set([
  'package.json',
  'package-lock.json',
  'vite.main.config.mts',
  'vite.preload.config.mts',
  'vite.runner.config.mts',
  'vite.renderer.config.ts',
  'electron-builder.config.cjs',
]);

/** 开发入口只创建一组服务；外部重启命令和构建变更都通过同一正常退出流程。 */
export async function startDevelopmentSession({
  projectRoot = resolve(process.env.MK_STUDIO_DEV_PROJECT_ROOT ?? repositoryRoot),
  sessionDirectory = resolve(
    process.env.MK_STUDIO_DEV_SESSION_DIR ?? join(projectRoot, '.cache', 'development'),
  ),
  port = Number(process.env.MK_STUDIO_DEV_PORT ?? 5173),
  environment = process.env,
  log = console.log,
} = {}) {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw new Error('开发端口必须是 1 至 65535 的整数。');

  let claim;
  try {
    claim = await claimDevelopmentSession({ directory: sessionDirectory, projectRoot });
  } catch (error) {
    if (error.code !== 'DEVELOPMENT_ALREADY_RUNNING') throw error;
    log('已有开发会话正在启动或运行，未重复构建或启动。使用 npm run dev:restart 请求正常重启。');
    return { existing: true };
  }

  const token = randomBytes(32).toString('hex');
  let control;
  let lifecycle;
  let configurationWatcher;
  let terminal;
  let configurationTimer;
  let cleanupPromise;
  let controlUrl = '';
  const logDevelopment = (message) => log(`[开发] ${message}`);

  async function cleanup() {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      clearTimeout(configurationTimer);
      configurationWatcher?.close();
      terminal?.close();
      process.off('SIGINT', requestStop);
      process.off('SIGTERM', requestStop);
      await control?.close();
      await claim.release();
    })();
    return cleanupPromise;
  }

  function reportError(error) {
    logDevelopment(error instanceof Error ? error.message : String(error));
  }

  function recordStatus(status) {
    if (!controlUrl || cleanupPromise) return;
    void claim.write({ token, controlUrl, ...status }).catch(reportError);
  }

  function requestStop() {
    void lifecycle.requestStop().catch(reportError);
  }

  try {
    control = await createDevelopmentControlServer({
      token,
      getStatus: () => ({ pid: process.pid, projectRoot, ...lifecycle.getStatus() }),
      onRestart: () => lifecycle.requestRestart({ full: true }),
      onStop: () => lifecycle.requestStop(),
      onError: reportError,
    });
    controlUrl = control.url;
    lifecycle = createDevelopmentLifecycle({
      createRuntime: (callbacks) =>
        createDevelopmentRuntime({
          projectRoot,
          port,
          environment,
          cacheDirectory: join(sessionDirectory, 'vite-cache'),
          ...callbacks,
        }),
      onStatus: recordStatus,
      onStopped: async (exitCode = 0) => {
        await cleanup();
        process.exitCode = exitCode;
      },
      log: logDevelopment,
    });
    await claim.write({ token, controlUrl, ...lifecycle.getStatus() });
    process.on('SIGINT', requestStop);
    process.on('SIGTERM', requestStop);
    await lifecycle.start();
    logDevelopment(`开发服务：http://127.0.0.1:${port}/`);
    logDevelopment(
      '界面代码热更新；后台任务代码更新时在原窗口替换后台进程；主进程或桌面接口更新后先请求正常关闭，再加载新代码。',
    );

    configurationWatcher = watch(projectRoot, (_event, filename) => {
      if (!filename || !configurationFiles.has(String(filename))) return;
      clearTimeout(configurationTimer);
      configurationTimer = setTimeout(() => {
        logDevelopment('开发配置或依赖已更新，请求完整重启开发服务。');
        void lifecycle.requestRestart({ full: true }).catch(reportError);
      }, 650);
    });

    if (process.stdin.isTTY) {
      terminal = createInterface({ input: process.stdin, output: process.stdout });
      terminal.on('line', (line) => {
        const command = line.trim().toLowerCase();
        if (command === 'rs' || command === 'restart')
          void lifecycle.requestRestart({ full: true }).catch(reportError);
        else if (command === 'stop' || command === 'quit') requestStop();
        else if (command === 'status') log(JSON.stringify(lifecycle.getStatus(), null, 2));
      });
      logDevelopment('终端命令：rs 正常重启，status 查看状态，stop 正常退出。');
    }
    return { existing: false, lifecycle, control, sessionDirectory };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startDevelopmentSession().catch((error) => {
    console.error(`[开发] 启动失败：${error.message}`);
    process.exitCode = 1;
  });
}
