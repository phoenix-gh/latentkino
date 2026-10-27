import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('discarding a settings draft uses an in-app confirmation and cancel keeps the draft', async () =>
  withContinuousFixture(async (fixture) => {
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const nativeDialogs: string[] = [];
      page.on('dialog', async (dialog) => {
        nativeDialogs.push(dialog.message());
        await dialog.dismiss().catch(() => {});
      });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      // 复制内置适配器得到可编辑的系统 / 任务提示词编辑框。
      await page.getByRole('button', { name: '模型适配', exact: true }).click();
      await page.getByRole('button', { name: '复制为新适配器', exact: true }).click();
      await expect(page.getByLabel('适配器名称')).toHaveValue(/（副本）/);
      const draft = page.getByLabel('任务提示词模板', { exact: true });
      const unsavedText = '尚未保存的工作台模板 {{brief}}';
      await draft.fill(unsavedText);
      await expect(page.locator('.header-right')).toContainText('有未保存修改');
      await page.getByRole('tab', { name: '存储', exact: true }).click();
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toContainText('当前设置有未保存修改');
      await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect(draft).toHaveValue(unsavedText);
      await page.getByRole('tab', { name: '存储', exact: true }).click();
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await expect(draft).toHaveValue(unsavedText);
      await expect(page.locator('.header-right')).toContainText('有未保存修改');
      await page.getByRole('tab', { name: '存储', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(page.getByRole('heading', { name: '媒体存储', exact: true })).toBeVisible();
      expect(nativeDialogs).toEqual([]);
    } finally {
      await application.close();
    }
  }));
