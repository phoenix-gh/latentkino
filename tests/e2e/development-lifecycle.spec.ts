import { chromium, expect, test, type Browser } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import {
  readDevelopmentSession,
  requestDevelopmentControl,
  type DevelopmentSessionRecord,
} from '../../scripts/development/session.mjs';

async function availablePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing isolated test port');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

async function prepareProject(projectRoot: string) {
  await mkdir(projectRoot, { recursive: true });
  await cp(resolve('src'), join(projectRoot, 'src'), { recursive: true });
  await mkdir(join(projectRoot, 'scripts'), { recursive: true });
  for (const name of [
    'package.json',
    'vite.main.config.mts',
    'vite.preload.config.mts',
    'vite.runner.config.mts',
    'vite.renderer.config.ts',
    // 后台与页面的 Vite 配置引用内置提示词生成插件。
    'scripts/builtin-prompts.mjs',
  ])
    await cp(resolve(name), join(projectRoot, name));
  await symlink(resolve('node_modules'), join(projectRoot, 'node_modules'), 'junction');
  await symlink(resolve('resources'), join(projectRoot, 'resources'), 'junction');
}

test('managed development preserves drafts during HMR and coordinates canceled, app and full restarts', async ({}, testInfo) =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(180000);
    const projectRoot = join(fixture.root, 'development-project');
    const sessionDirectory = join(projectRoot, '.cache', 'development');
    await prepareProject(projectRoot);
    const rendererPort = await availablePort();
    const debugPort = await availablePort();
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      MK_STUDIO_DEV_PROJECT_ROOT: projectRoot,
      MK_STUDIO_DEV_SESSION_DIR: sessionDirectory,
      MK_STUDIO_DEV_PORT: String(rendererPort),
      MK_STUDIO_DEV_DEBUG_PORT: String(debugPort),
      MK_STUDIO_TEST: '1',
      MK_STUDIO_DATA: fixture.root,
    };
    delete environment.ELECTRON_RUN_AS_NODE;
    let output = '';
    let session: DevelopmentSessionRecord | null = null;
    let browser: Browser | undefined;
    const manager: ChildProcess = spawn(process.execPath, [resolve('scripts/dev-desktop.mjs')], {
      cwd: resolve('.'),
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    manager.stdout!.on('data', (chunk) => (output = (output + String(chunk)).slice(-64000)));
    manager.stderr!.on('data', (chunk) => (output = (output + String(chunk)).slice(-64000)));

    async function status() {
      session = await readDevelopmentSession(sessionDirectory);
      if (!session) return null;
      return (await requestDevelopmentControl(session, 'status')) as DevelopmentSessionRecord;
    }

    async function connectWorkspace() {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
      const page = browser.contexts()[0].pages()[0];
      await expect(page.locator('.application')).toBeVisible();
      return page;
    }

    try {
      await expect.poll(async () => (await status())?.phase, { timeout: 60000 }).toBe('running');
      const initialStatus = await status();
      expect(initialStatus?.userDataPath).toBe(fixture.root);
      expect(initialStatus?.dbPath).toBe(join(fixture.root, 'studio.sqlite'));
      const firstPid = initialStatus!.electronPid;
      let page = await connectWorkspace();
      const draft = page.getByLabel('文字创意', { exact: true });
      const originalText = await draft.inputValue();
      const unsavedText = `${originalText}\n开发热更新必须保留的草稿`;
      await draft.fill(unsavedText);
      await expect(page.locator('.header-right')).toContainText('有未保存修改');
      await page.evaluate(() => Reflect.set(window, '__developmentDocument', 'original'));

      const appPath = join(projectRoot, 'src', 'renderer', 'App.tsx');
      const appSource = await readFile(appPath, 'utf8');
      await writeFile(
        appPath,
        appSource.replace('<span>MK Video Studio</span>', '<span>MK Video Studio HMR</span>'),
      );
      await expect(page.locator('.brand')).toContainText('MK Video Studio HMR');
      await expect(draft).toHaveValue(unsavedText);
      expect(await page.evaluate(() => Reflect.get(window, '__developmentDocument'))).toBe(
        'original',
      );
      expect((await status())?.electronPid).toBe(firstPid);

      const runnerPath = join(projectRoot, 'src', 'runner.ts');
      const runnerSource = await readFile(runnerPath, 'utf8');
      await writeFile(
        runnerPath,
        `${runnerSource}\nconsole.error('MK_DEVELOPMENT_RUNNER_UPDATED');\n`,
      );
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toContainText('当前内容尚未保存');
      await confirmation.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect.poll(async () => (await status())?.phase).toBe('running');
      await expect(draft).toHaveValue(unsavedText);
      expect((await status())?.electronPid).toBe(firstPid);
      expect(output).not.toContain('MK_DEVELOPMENT_RUNNER_UPDATED');

      // 完整重启先确认退出，旧进程真正退出后才由同一管理器重新创建服务和应用。
      await requestDevelopmentControl(session!, 'restart');
      await expect(confirmation).toContainText('当前内容尚未保存');
      await confirmation.getByRole('button', { name: '放弃修改并离开', exact: true }).click();
      await expect
        .poll(async () => (await status())?.electronPid, { timeout: 60000 })
        .not.toBe(firstPid);
      await expect.poll(async () => (await status())?.phase, { timeout: 60000 }).toBe('running');
      expect(output).toContain('MK_DEVELOPMENT_RUNNER_UPDATED');
      page = await connectWorkspace();
      await expect(page.getByLabel('文字创意', { exact: true })).toHaveValue(originalText);
      const secondPid = (await status())!.electronPid;

      const mainPath = join(projectRoot, 'src', 'main.ts');
      await writeFile(
        mainPath,
        `${await readFile(mainPath, 'utf8')}\n// 隔离测试：验证主进程构建更新。\n`,
      );
      await expect
        .poll(async () => (await status())?.electronPid, { timeout: 60000 })
        .not.toBe(secondPid);
      await expect.poll(async () => (await status())?.phase, { timeout: 60000 }).toBe('running');
      expect((await status())?.rendererUrl).toBe(`http://127.0.0.1:${rendererPort}/`);
      await connectWorkspace();

      const stopped = new Promise<void>((resolve) => manager.once('exit', () => resolve()));
      await requestDevelopmentControl(session!, 'stop');
      await stopped;
      expect(await readDevelopmentSession(sessionDirectory)).toBeNull();
      expect(manager.exitCode).toBe(0);
    } finally {
      await testInfo.attach('development-output', { body: output, contentType: 'text/plain' });
      // 失败清理仅针对本测试创建、使用独立临时数据的进程，不操作用户开发会话。
      if (manager.exitCode === null) {
        const current = await status().catch(() => null);
        if (current?.projectRoot === projectRoot && typeof current.electronPid === 'number') {
          try {
            process.kill(current.electronPid);
          } catch {}
        }
        manager.kill();
        await new Promise<void>((resolve) => manager.once('exit', () => resolve()));
      }
      if (browser?.isConnected()) await browser.close().catch(() => {});
    }
  }));
