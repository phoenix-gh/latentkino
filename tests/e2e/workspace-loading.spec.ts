import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';

let fixtureDirectory = '';
let server: ViteDevServer;
let serverUrl = '';

test.beforeAll(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), 'mk-workspace-bootstrap-'));
  server = await createServer({
    configFile: resolve('vite.renderer.config.ts'),
    cacheDir: join(fixtureDirectory, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing isolated Vite address');
  serverUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
  await rm(fixtureDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

async function launchBootstrapHarness(withDesktopBridge = false) {
  const applicationDirectory = await mkdtemp(join(fixtureDirectory, 'app-'));
  await mkdir(join(applicationDirectory, 'data'));
  await writeFile(
    join(applicationDirectory, 'package.json'),
    JSON.stringify({ name: 'mk-workspace-loading-test', version: '0.0.0', main: 'main.cjs' }),
  );
  await writeFile(
    join(applicationDirectory, 'preload.cjs'),
    withDesktopBridge
      ? `const { contextBridge, ipcRenderer } = require('electron');
        contextBridge.exposeInMainWorld('studio', { desktop: {
          recover: () => ipcRenderer.invoke('test:recover'),
          loadingFailed: message => ipcRenderer.invoke('test:loading-failed', message)
        } });`
      : '',
  );
  await writeFile(
    join(applicationDirectory, 'main.cjs'),
    `const { app, BrowserWindow, ipcMain } = require('electron');
      const { join } = require('node:path');
      app.setPath('userData', join(__dirname, 'data'));
      global.bootstrapRecoveryCount = 0;
      global.bootstrapFailureMessage = '';
      ipcMain.handle('test:recover', () => { global.bootstrapRecoveryCount += 1; });
      ipcMain.handle('test:loading-failed', (_, message) => { global.bootstrapFailureMessage = message; });
      app.whenReady().then(() => {
        const window = new BrowserWindow({ show: false, webPreferences: {
          preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true
        } });
        window.loadURL('about:blank');
      });`,
  );
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) => name !== 'ELECTRON_RUN_AS_NODE' && typeof value === 'string',
    ),
  ) as Record<string, string>;
  return electron.launch({ args: [applicationDirectory], env: environment });
}

async function closeBootstrapHarness(application: ElectronApplication) {
  // 此窗口只用于临时加载页测试，不持有用户项目或未保存内容。
  await application.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  });
  await application.close();
}

async function loadHarnessWorkspace(application: ElectronApplication) {
  await application.evaluate(
    ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url),
    serverUrl,
  );
}

test('a failed workspace import offers recovery before React runs and a retry can finish loading', async () => {
  test.setTimeout(90000);
  const application = await launchBootstrapHarness();
  try {
    const page = await application.firstWindow();
    const nativeDialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type());
      await dialog.dismiss();
    });
    await page.route('**/workspace.tsx*', (route) => route.abort('failed'));
    await loadHarnessWorkspace(application);
    const failure = page.locator('[data-workspace-failure]');
    await expect(
      failure.getByRole('heading', { name: '工作台加载失败', exact: true }),
    ).toBeVisible();
    await expect(failure).toContainText('项目和设置仍保留');
    await expect(page.getByText('正在加载工作台…', { exact: true })).toHaveCount(0);

    await page.unroute('**/workspace.tsx*');
    await failure.getByRole('button', { name: '重新加载工作台', exact: true }).click();
    await expect(page.getByText('请通过桌面应用打开工作台。', { exact: true })).toBeVisible();
    await expect(failure).toHaveCount(0);
    expect(nativeDialogs).toEqual([]);
  } finally {
    await closeBootstrapHarness(application);
  }
});

test('an expired startup never lets a late module replace its recovery surface', async () => {
  test.setTimeout(90000);
  const application = await launchBootstrapHarness();
  let releaseWorkspace = () => {};
  const workspaceGate = new Promise<void>((resolveGate) => {
    releaseWorkspace = resolveGate;
  });
  try {
    const page = await application.firstWindow();
    await page.addInitScript(() => {
      const schedule = window.setTimeout;
      window.setTimeout = ((callback: TimerHandler, delay?: number, ...arguments_: unknown[]) =>
        schedule(
          callback,
          delay === 20000 ? 50 : delay,
          ...arguments_,
        )) as typeof window.setTimeout;
    });
    await page.route('**/workspace.tsx*', async (route) => {
      await workspaceGate;
      await route.continue();
    });
    await loadHarnessWorkspace(application);
    const failure = page.locator('[data-workspace-failure]');
    await expect(
      failure.getByRole('heading', { name: '工作台加载超时', exact: true }),
    ).toBeVisible();
    releaseWorkspace();
    await page.evaluate((url) => import(url).then(() => true), `${serverUrl}/workspace.tsx`);
    await expect(
      failure.getByRole('heading', { name: '工作台加载超时', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('请通过桌面应用打开工作台。', { exact: true })).toHaveCount(0);
  } finally {
    releaseWorkspace();
    await closeBootstrapHarness(application);
  }
});

test('a desktop loading failure reports its cause and delegates recovery to the desktop lifecycle', async () => {
  const application = await launchBootstrapHarness(true);
  try {
    const page = await application.firstWindow();
    await page.route('**/workspace.tsx*', (route) => route.abort('failed'));
    await loadHarnessWorkspace(application);
    const failure = page.locator('[data-workspace-failure]');
    await expect(failure).toBeVisible();
    await expect
      .poll(() => application.evaluate(() => (globalThis as any).bootstrapFailureMessage))
      .not.toBe('');
    await failure.getByRole('button', { name: '重新加载工作台', exact: true }).click();
    await expect
      .poll(() => application.evaluate(() => (globalThis as any).bootstrapRecoveryCount))
      .toBe(1);
  } finally {
    await closeBootstrapHarness(application);
  }
});
