import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('single/multi segment editor preserves content and opens history only on demand', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-ui-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: '森林奇遇' });
  const a = ps.createVideo({ projectId: p.id, title: '单段视频' }),
    b = ps.createVideo({ projectId: p.id, title: '多段视频' });
  ps.newSegment(b.id, 1, '遇见小鹿', 8);
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await expect(page.getByTestId('segment-cards')).toHaveCount(0);
    await expect(page.getByLabel('镜头描述', { exact: true })).toBeVisible();
    await page.getByLabel('镜头描述', { exact: true }).fill('女孩推开森林之门');
    await page.getByRole('button', { name: '历史', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '生成历史' })).toBeVisible();
    await page.getByRole('button', { name: '关闭历史' }).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toHaveValue('女孩推开森林之门');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByRole('button', { name: '多段视频', exact: true }).click();
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await expect(page.getByTestId('segment-cards').getByRole('button')).toHaveCount(2);
    await expect(page.getByTestId('segment-cards').getByRole('spinbutton')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/workbench.png' });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
