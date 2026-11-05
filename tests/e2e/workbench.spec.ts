import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('a manually added storyboard segment keeps its content and opens history only on demand', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-ui-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: '森林奇遇' });
  ps.createVideo({ projectId: p.id, title: '单段视频' });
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
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await expect(page.getByText('把故事变成分镜段', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '手动添加分镜段', exact: true }).click();
    const description = page.getByRole('textbox', { name: '本段简述', exact: true });
    await description.fill('女孩推开森林之门');
    // 未保存的分镜段还没有视频段落，视频栏提示先保存。
    await expect(page.getByText('保存分镜段后即可编写提示词并生成视频。')).toBeVisible();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '生成历史' })).toHaveCount(0);
    await page.getByRole('button', { name: '生成历史', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '生成历史' })).toBeVisible();
    await page.getByRole('button', { name: '关闭历史' }).click();
    await expect(description).toHaveText('女孩推开森林之门');
    await page.screenshot({ path: 'test-results/workbench.png' });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
