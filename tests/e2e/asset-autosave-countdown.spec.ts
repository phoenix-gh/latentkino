import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('editing restarts the ten second autosave countdown and closing saves immediately', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '倒计时角色',
      design: '原始描述',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const editor = page.getByLabel('画面描述', { exact: true });
      const heading = page.locator('.image-creation-editor-heading');
      await expect(editor).toHaveText('原始描述');
      await page.clock.install();
      await editor.fill('第一次修改');
      await expect(heading.getByText('10 秒后自动保存')).toBeVisible();
      await page.clock.runFor(5000);
      await expect(heading.getByText('5 秒后自动保存')).toBeVisible();
      await editor.fill('再次修改');
      await expect(heading.getByText('10 秒后自动保存')).toBeVisible();
      await page.clock.runFor(9000);
      await expect(heading.getByText('1 秒后自动保存')).toBeVisible();
      const before = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value.content.design;
      }, asset.id);
      expect(before).toBe('原始描述');
      await page.clock.runFor(1000);
      await expect(heading.getByText('已自动保存')).toBeVisible();
      const after = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value.content.design;
      }, asset.id);
      expect(after).toBe('再次修改');
      await editor.fill('关闭前修改');
      await page.getByRole('button', { name: '收起图片创作' }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      await expect(editor).toHaveText('关闭前修改');
    } finally {
      await app.close();
    }
  }));
