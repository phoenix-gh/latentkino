import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('a new image creation draft does not display unrelated project records', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'image_creation',
      'unrelated-image-creation',
      {
        projectId: fixture.project.id,
        source: 'workflow',
        name: '其他测试记录',
        assetType: 'character',
        prompt: '其他任务提示词',
        size: '1024x1024',
        status: 'cancelled',
        error: '其他任务的关机信息',
        fileIds: [],
        saved: {},
      },
      0,
      fixture.project.id,
    );
    const app = await launchDesktop(fixture.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          const result = await original(event, method, input);
          if (method === 'images.list') (globalThis as any).imageCreationListLoaded = true;
          return result;
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect
        .poll(() => app.evaluate(() => Boolean((globalThis as any).imageCreationListLoaded)))
        .toBe(true);
      const output = page.getByRole('region', { name: '生成结果' });
      await expect(output.getByText('让第一个画面在这里诞生')).toBeVisible();
      await expect(output).not.toContainText('其他测试记录');
      await expect(output).not.toContainText('其他任务的关机信息');
      await expect(output.locator('.image-stage-status')).toHaveCount(0);
      await expect(output.getByText('生成记录', { exact: true })).toHaveCount(0);
      await expect(output.getByText('生成详情', { exact: true })).toHaveCount(0);
      expect(fixture.db.require('image_creation', 'unrelated-image-creation')).toBeTruthy();
    } finally {
      await app.close();
    }
  }));
