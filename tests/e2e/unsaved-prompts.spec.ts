import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDesktop } from './helpers/desktop';
import { answerConfirmation } from './helpers/confirmation';

test('cancelled close, quit and reload preserve unsaved templates and keep the runner alive', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-dirty-template-'));
  const application = await launchDesktop(data);
  try {
    const page = await application.firstWindow();
    const nativeDialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.message());
      await dialog.dismiss().catch(() => {});
    });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    // 提示词模板页直接打开第一份模板的编辑框（内置默认 + 自定义，见 ADR-0003）。
    await page.getByRole('tab', { name: '任务提示词', exact: true }).click();
    await expect(page.getByLabel('任务提示词模板')).toBeVisible();
    await page.getByLabel('任务提示词模板').fill('尚未保存的创意模板 {{brief}}');
    await expect(page.getByText('有未保存修改', { exact: true }).first()).toBeVisible();
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].close();
    });
    await answerConfirmation(page, false);
    await application.evaluate(({ app }) => {
      app.quit();
    });
    await answerConfirmation(page, false);
    expect(await page.evaluate(() => window.studio.system.health())).toMatchObject({
      ok: true,
      value: { runnerReady: true, dbReady: true },
    });
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.reload();
    });
    await answerConfirmation(page, false);
    await expect(page.getByLabel('任务提示词模板')).toHaveValue('尚未保存的创意模板 {{brief}}');
    expect(nativeDialogs).toEqual([]);
    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.reload();
    });
    await answerConfirmation(page, true);
    await expect(page.locator('.application')).toBeVisible();
    expect(await page.evaluate(() => window.studio.system.health())).toMatchObject({ ok: true });
  } finally {
    await application.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
