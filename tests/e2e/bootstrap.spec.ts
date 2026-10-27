import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('desktop opens its own workspace and connects the isolated persistence process', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-electron-'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    timeout: 15000,
  });
  try {
    const page = await app.firstWindow();
    await expect(page).toHaveTitle('MK Video Studio');
    await expect(page.locator('.app-header')).toBeVisible();
    await page.reload();
    await expect(page.locator('.app-header')).toBeVisible();
    const result = await page.evaluate(() => window.studio.system.health());
    expect(result).toMatchObject({ ok: true, value: { dbReady: true, runnerReady: true } });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
