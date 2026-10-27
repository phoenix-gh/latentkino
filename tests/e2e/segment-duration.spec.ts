import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('segment duration edits save, update total and survive switching segments', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-duration-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: 'P' }),
    v = ps.createVideo({ projectId: p.id, title: 'V' });
  ps.newSegment(v.id, 1, 'Second', 5);
  db.close();
  const env: Record<string, string> = {
    ...(Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>),
    MK_STUDIO_DATA: data,
    MK_STUDIO_TEST: '1',
  };
  const app = await electron.launch({ args: [process.env.MK_STUDIO_TEST_APP ?? '.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    const cards = page.getByTestId('segment-cards');
    await cards.getByRole('button').last().click();
    const seconds = page.getByLabel('当前段落秒数', { exact: true });
    await expect(seconds).toHaveValue('5');
    await seconds.fill('6.5');
    await expect(page.getByText('预计 31.5 秒', { exact: true })).toBeVisible();
    await cards.getByRole('button').first().click();
    await expect(page.getByRole('dialog', { name: '保存当前修改？' })).toBeVisible();
    await page.getByRole('button', { name: '保存并继续', exact: true }).click();
    await expect(seconds).toHaveValue('25');
    await cards.getByRole('button').last().click();
    await expect(seconds).toHaveValue('6.5');
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
