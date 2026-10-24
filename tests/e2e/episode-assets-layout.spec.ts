import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('asset list scrolls independently while the editor stays fixed and keeps drafts', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const old = f.projects.workspace(f.video.id).video;
    f.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const a = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'character',
      name: '林间女孩',
      description: '短发女孩，穿绿色雨衣。',
      prompt: '森林中的女孩，柔和晨光。',
    });
    f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'scene',
      name: '森林小路',
      description: '薄雾中的林间小路。',
      prompt: 'A forest path',
    });
    for (let i = 0; i < 12; i++)
      f.assets.create({
        projectId: f.project.id,
        videoId: f.video.id,
        type: 'prop',
        name: `道具 ${i + 1}`,
        description: '测试列表滚动',
        prompt: 'Prop',
      });
    await f.assets.addVersion(a.id, resolve('tests/fixtures/visuals/forest.png'));
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      const card = page.locator('.ea-card').filter({ hasText: '林间女孩' });
      await expect(card.locator('img')).toBeVisible();
      await expect(card).toContainText('待采用图片');
      await card.getByRole('button', { name: '编辑素材 林间女孩', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true }),
        library = page.locator('.ea-library');
      const switchPanel = async (name: string) => {
        const tab = editor.getByRole('tab', { name, exact: true });
        if (await tab.isVisible()) await tab.click();
      };
      await switchPanel('素材设定');
      await editor.getByLabel('外观描述与本集用途', { exact: true }).fill('保留未保存的外观修改');
      await page
        .locator('.ea-card')
        .filter({ hasText: '森林小路' })
        .getByRole('button', { name: '编辑素材 森林小路', exact: true })
        .click();
      await card.getByRole('button', { name: '编辑素材 林间女孩', exact: true }).click();
      await expect(editor.getByLabel('外观描述与本集用途', { exact: true })).toHaveValue(
        '保留未保存的外观修改',
      );
      await editor.getByRole('button', { name: '保存素材', exact: true }).click();
      await expect(editor.getByText('已保存', { exact: true })).toBeVisible();
      await switchPanel('参考图片');
      await editor.getByRole('button', { name: '放大预览参考图', exact: true }).click();
      await expect(
        page.getByRole('dialog', { name: '参考图预览', exact: true }).getByRole('img'),
      ).toBeVisible();
      await page.getByRole('button', { name: '关闭参考图预览', exact: true }).click();
      await editor.getByRole('button', { name: '采用此版本', exact: true }).click();
      await expect(card).toContainText('已采用');
      await editor.getByRole('button', { name: '更多素材操作', exact: true }).click();
      await expect(
        page.getByRole('menuitem', { name: '升级为共享素材', exact: true }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      for (const width of [1920, 1280, 900]) {
        await page.setViewportSize({ width, height: 900 });
        await switchPanel('参考图片');
        const before = await editor.boundingBox();
        await library.hover();
        await page.mouse.wheel(0, 700);
        await expect.poll(() => library.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        const after = await editor.boundingBox();
        expect(after!.y).toBeCloseTo(before!.y, 0);
        expect(after!.height).toBeCloseTo(before!.height, 0);
        expect(after!.y + after!.height).toBeLessThanOrEqual(900);
        expect(await page.locator('.main-workspace').evaluate((el) => el.scrollTop)).toBe(0);
        expect(await editor.evaluate((el) => el.scrollTop)).toBe(0);
        await expect(
          editor.getByRole('button', { name: '保存素材', exact: true }),
        ).toBeInViewport();
        await expect(
          editor.getByRole('button', { name: '采用此版本', exact: true }),
        ).toBeInViewport();
        await library.evaluate((el) => (el.scrollTop = 0));
        await page.screenshot({ path: `.cache/episode-assets-fixed-${width}.png` });
      }
      await switchPanel('素材设定');
      const prompt = editor.getByLabel('图片提示词', { exact: true });
      await prompt.fill('长提示词内容，验证固定编辑区。\n'.repeat(40));
      const toolbarBefore = await editor.locator('.ea-editor-heading').boundingBox();
      await prompt.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const toolbarAfter = await editor.locator('.ea-editor-heading').boundingBox();
      expect(toolbarAfter!.y).toBeCloseTo(toolbarBefore!.y, 0);
      await expect(editor.getByRole('button', { name: '保存素材', exact: true })).toBeInViewport();
      await prompt.fill('森林中的女孩，柔和晨光。');
      await page.getByRole('button', { name: '添加条目', exact: true }).click();
      const list = page.getByRole('dialog', { name: '本集素材清单', exact: true });
      await expect(list.getByLabel('条目 1 名称')).toBeVisible();
      await list.getByRole('button', { name: '移除条目 1', exact: true }).click();
      await page.getByRole('button', { name: '关闭本集素材清单', exact: true }).click();
      await expect(list).toHaveCount(0);
      await page.setViewportSize({ width: 1920, height: 900 });
      await page.getByRole('button', { name: '外观设置', exact: true }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: '.cache/episode-assets-fixed-dark.png' });
      const saved = await page.evaluate(async (id) => {
        const result = await window.studio.videos.get({ videoId: id });
        if (!result.ok) throw Error(result.error.message);
        return result.value.assets;
      }, f.video.id);
      expect(saved.find((x) => x.id === a.id)?.description).toBe('保留未保存的外观修改');
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
