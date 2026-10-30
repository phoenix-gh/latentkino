import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('outside clicks dismiss only the topmost preview or history drawer', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '抽屉角色',
      design: '角色描述',
      prompt: '',
    });
    await fixture.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `素材操作 ${asset.name}` }).click();
      await page.getByRole('menuitem', { name: '生成历史' }).click();
      const history = page.getByRole('dialog', { name: `生成历史 · ${asset.name}` });
      await expect(history).toBeVisible();
      await history.getByRole('button', { name: '预览历史图片 1' }).click();
      const preview = page.getByRole('dialog', { name: '素材版本预览' });
      await expect(preview).toBeVisible();
      await page.mouse.click(5, 5);
      await expect(preview).toHaveCount(0);
      await expect(history).toBeVisible();
      await page.mouse.click(5, 5);
      await expect(history).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));

test('clicking outside video settings keeps the existing unsaved changes confirmation', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '视频设置', exact: true });
      await settings.getByRole('button', { name: '9:16', exact: true }).click();
      await page.mouse.click(5, 5);
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toContainText('视频设置有未保存修改');
      await page.mouse.click(5, 5);
      await expect(confirmation).toHaveCount(0);
      await expect(settings).toBeVisible();
      await expect(settings.getByRole('button', { name: '9:16', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    } finally {
      await app.close();
    }
  }));
