import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('packaged Windows application keeps projects across restart without development PATH', async () => {
  const executablePath =
    process.env.MK_STUDIO_TEST_EXE ??
    join(process.cwd(), 'out/MK Video Studio-win32-x64/mk-video-studio.exe');
  test.skip(!process.env.MK_STUDIO_PACKAGED, 'Run explicitly after packaging');
  expect(existsSync(executablePath)).toBe(true);
  const data = mkdtempSync(join(tmpdir(), 'mk-installed-')),
    env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>;
  const launch = () =>
    electron.launch({
      executablePath,
      args: [],
      env: { ...env, PATH: '', MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await expect(page).toHaveTitle('MK Video Studio');
    const project = await page.evaluate(async () => {
      const r = await window.studio.projects.create({ name: '重启保留项目' });
      if (!r.ok) throw Error(r.error.message);
      const v = await window.studio.videos.create({ projectId: r.value.id, title: '本地视频' });
      if (!v.ok) throw Error(v.error.message);
      return r.value;
    });
    await closeDesktop(app);
    app = await launch();
    page = await app.firstWindow();
    const result = await page.evaluate(() => window.studio.projects.list());
    expect(result).toMatchObject({
      ok: true,
      value: expect.arrayContaining([
        expect.objectContaining({ id: project.id, name: '重启保留项目' }),
      ]),
    });
    await expect(page.getByText('本地视频', { exact: true }).first()).toBeVisible();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
