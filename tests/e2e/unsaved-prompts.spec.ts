import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('cancelled close, quit and reload preserve unsaved templates and keep the runner alive', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-dirty-template-')),
    env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, value]) => k !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
      ),
    ) as Record<string, string>,
    executablePath = process.env.MK_STUDIO_TEST_EXE,
    app = await electron.launch({
      ...(executablePath
        ? { executablePath, args: [] }
        : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
      env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '分镜制作与通用工具', exact: true }).click();
    await page.getByLabel('任务提示词模板').fill('尚未保存的创意模板 {{brief}}');
    await expect(page.getByText('有未保存修改', { exact: true }).first()).toBeVisible();
    await app.evaluate(({ dialog }) => {
      (globalThis as any).closePrompts = 0;
      dialog.showMessageBoxSync = () => {
        (globalThis as any).closePrompts++;
        return 0;
      };
    });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].close();
    });
    await expect.poll(() => app.evaluate(() => (globalThis as any).closePrompts)).toBe(1);
    await app.evaluate(({ app }) => {
      app.quit();
    });
    await expect.poll(() => app.evaluate(() => (globalThis as any).closePrompts)).toBe(2);
    expect(await page.evaluate(() => window.studio.system.health())).toMatchObject({
      ok: true,
      value: { runnerReady: true, dbReady: true },
    });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.reload();
    });
    await expect.poll(() => app.evaluate(() => (globalThis as any).closePrompts)).toBe(3);
    await expect(page.getByLabel('任务提示词模板')).toHaveValue('尚未保存的创意模板 {{brief}}');
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
