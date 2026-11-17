import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('图文共享：存入、复制到本集、独立修改、撤销重做并保存重开', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '新建文字卡', exact: true }).click();
      await page.getByLabel('第 1 行文字').fill('系列统一角标');
      await page.getByLabel('第 1 行文字').blur();
      const firstCard = page.locator('.edit-graphic-asset').first();
      await firstCard.hover();
      await firstCard.getByRole('button', { name: /^图文操作：/ }).click();
      await page.getByRole('menuitem', { name: '存入项目共享', exact: true }).click();
      await expect(
        page.getByText('已存入项目共享，其他集可复制使用。', { exact: true }),
      ).toBeVisible();
      await firstCard.hover();
      await firstCard.getByRole('button', { name: /^图文操作：/ }).click();
      await page.getByRole('menuitem', { name: '存入项目共享', exact: true }).click();
      const shared = page.locator('.edit-graphic-asset.shared');
      const local = page.locator('.edit-graphic-asset:not(.shared)');
      const picker = page.getByRole('dialog', { name: '从项目共享导入', exact: true });
      // 共享库按需打开，不占用图文素材栏；关闭弹窗不创建副本。
      await expect(shared).toHaveCount(0);
      await page.getByRole('button', { name: '从项目共享导入', exact: true }).click();
      await expect(picker).toBeVisible();
      await expect(shared).toHaveCount(2);
      await expect(local).toHaveCount(1);
      await expect(shared.first()).toContainText('系列统一角标');
      const confirmImport = picker.getByRole('button', { name: '确定导入', exact: true });
      const choices = picker.getByRole('button', { name: /^选择共享图文：/ });
      await expect(confirmImport).toBeDisabled();
      await choices.first().click();
      await expect(choices.first()).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Delete');
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(local).toHaveCount(1);
      await page.getByRole('button', { name: '从项目共享导入', exact: true }).click();
      await expect(confirmImport).toBeDisabled();
      await choices.first().focus();
      await page.keyboard.press('Space');
      await choices.last().click();
      await expect(picker.getByText('已选 2 个', { exact: true })).toBeVisible();
      await expect(local).toHaveCount(1);
      await choices.last().click();
      await expect(picker.getByText('已选 1 个', { exact: true })).toBeVisible();
      await choices.last().click();
      await picker.screenshot({ path: '.cache/shared-graphics-import-dialog.png' });
      await confirmImport.click();
      await expect(picker).toHaveCount(0);
      await expect(local).toHaveCount(3);
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await expect(local).toHaveCount(1);
      await expect(shared).toHaveCount(0);
      await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
      await expect(local).toHaveCount(3);
      await local
        .last()
        .getByRole('button', { name: /^图文素材：/ })
        .click();
      await page.getByLabel('第 1 行文字').fill('本集独立修改');
      await page.getByLabel('第 1 行文字').blur();
      await expect(local.first()).toContainText('系列统一角标');
      await expect(local.last()).toContainText('本集独立修改');
      // 卡片只保留缩略图和一行名称，操作悬浮在图内，不再占用整行空间。
      await local.last().hover();
      const cardBounds = await local.last().boundingBox();
      const actionsBounds = await local.last().locator('.edit-graphic-actions').boundingBox();
      expect(cardBounds!.height).toBeLessThan(100);
      expect(actionsBounds!.y + actionsBounds!.height).toBeLessThan(cardBounds!.y + 64);
      await page
        .locator('.edit-graphic-library')
        .screenshot({ path: '.cache/shared-graphics-compact.png' });
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      await page.reload();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await expect(shared).toHaveCount(0);
      await expect(local).toHaveCount(3);
      await expect(local.last()).toContainText('本集独立修改');
      const stored = await page.evaluate(async (videoId) => {
        const result = await window.studio.editing.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, fixture.video.id);
      expect(stored.document.graphicLibrary?.map((asset) => asset.origin)).toEqual([
        'manual',
        'manual',
        'manual',
      ]);
      expect(stored.sharedGraphicAssets[0].asset.lines[0].text).toBe('系列统一角标');
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
