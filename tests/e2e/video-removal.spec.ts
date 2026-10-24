import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
test('video library confirms deletion and clears current video without affecting others', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    f.projects.createVideo({ projectId: f.project.id, title: '保留视频' });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      await page.getByRole('button', { name: '删除视频：C', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '删除视频', exact: true });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(page.getByRole('button', { name: '打开视频：C', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '删除视频：C', exact: true }).click();
      await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: '打开视频：C', exact: true })).toHaveCount(0);
      await expect(
        page.locator('.video-nav').getByRole('button', { name: 'C', exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: '打开视频：保留视频', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: '删除视频：保留视频', exact: true }).click();
      await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '从一小段创意开始', exact: true }),
      ).toBeVisible();
      await expect(page.getByText('记录不存在或已不可用。', { exact: true })).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
