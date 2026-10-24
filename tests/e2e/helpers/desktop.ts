import { _electron as electron } from '@playwright/test';
import { resolve } from 'node:path';
export async function launchDesktop(data: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? resolve('.cache/e2e-app')],
    env: {
      ...env,
      MK_STUDIO_DATA: data,
      MK_STUDIO_TEST: '1',
      MK_STUDIO_TOOLS_DIR: resolve('resources/media-tools'),
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  await page.waitForSelector('.application');
  return app;
}
