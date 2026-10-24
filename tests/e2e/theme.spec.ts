import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDesktop } from './helpers/desktop';
test('theme modes persist, follow system changes and do not discard a modal draft', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-theme-')),
    app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByRole('button', { name: '外观设置', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('button', { name: '外观设置', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '浅色', exact: true }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.getByRole('button', { name: '外观设置', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '跟随系统', exact: true }).click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.getByRole('button', { name: '新建项目', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
    await dialog.getByLabel('项目名称', { exact: true }).fill('未保存的项目名称');
    await page.mouse.click(5, 5);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('项目名称', { exact: true })).toHaveValue('未保存的项目名称');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
