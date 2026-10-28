import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('opening a shared suggestion creates an episode copy before editing and leaves its source unchanged', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    const source = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '共享森林',
      design: '共享画面',
      prompt: 'Forest',
    });
    const image = await fixture.assets.addVersion(
      source.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    fixture.db.put(
      'stage',
      'episode-shared-suggestion',
      {
        videoId: fixture.video.id,
        stage: 'assets',
        status: 'confirmed',
        content: [{ type: 'scene', name: source.name, description: '林地', prompt: 'Forest' }],
      },
      0,
      fixture.video.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${source.name}`, exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true });
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText('共享画面');
      await editor.getByLabel('画面描述', { exact: true }).fill('本集独立画面');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      const result = await page.evaluate(async (videoId) => {
        const workspace = await window.studio.videos.get({ videoId });
        if (!workspace.ok) throw Error(workspace.error.message);
        const copy = workspace.value.assets.find(
          (asset) => asset.videoId === videoId && asset.name === '共享森林',
        );
        if (!copy) throw Error('Missing episode copy');
        const draft = await window.studio.assets.getDraft({ assetId: copy.id });
        if (!draft.ok) throw Error(draft.error.message);
        return { copy, draft: draft.value };
      }, fixture.video.id);
      expect(result.copy).toMatchObject({
        sourceAssetVersionId: image.id,
        adoptedVersionId: image.id,
        design: '共享画面',
      });
      expect(result.draft.content.design).toBe('本集独立画面');
      const library = await page.evaluate(async (projectId) => {
        const response = await window.studio.assets.list({ projectId });
        if (!response.ok) throw Error(response.error.message);
        return response.value;
      }, fixture.project.id);
      expect(library.assets.find((asset) => asset.id === source.id)).toEqual(source);
    } finally {
      await application.close();
    }
  }));

test('episode assets reuse the image creator and restore last edits without changing official snapshots', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '林间女孩',
      brief: '原简单描述',
      design: '原画面描述',
      prompt: '原提示词',
    });
    const version = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      const card = page.locator('.ea-card').filter({ hasText: asset.name });
      await page.setViewportSize({ width: 1920, height: 1000 });
      const overviewBounds = await card.boundingBox();
      expect(overviewBounds!.width).toBeCloseTo(216, 0);
      expect(overviewBounds!.width / overviewBounds!.height).toBeCloseTo(16 / 9, 2);
      await expect(card.locator('.ea-card-type')).toHaveText('角色');
      await expect(page.locator('.ea-extraction').getByLabel('搜索本集素材')).toBeVisible();
      await card.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      expect((await card.boundingBox())!.width).toBeCloseTo(216, 0);
      const dialog = page.getByRole('region', { name: '图片创作', exact: true });
      const editor = dialog.getByRole('complementary', { name: '素材编辑', exact: true });
      await expect(editor.locator('.image-description-composer')).toBeVisible();
      await expect(page.getByRole('dialog', { name: '图片创作', exact: true })).toHaveCount(0);
      await expect(page.locator('.ea-layout > .image-creation-editor')).toHaveCount(1);
      await expect(
        dialog.locator('.image-creation-editor-heading').getByText(asset.name, { exact: true }),
      ).toBeVisible();
      await expect(dialog.getByLabel('类型', { exact: true })).toHaveCount(0);
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText('原画面描述');
      await expect(dialog.getByRole('button', { name: '模板工具', exact: true })).toBeVisible();
      await expect(editor.getByRole('button', { name: '保存素材', exact: true })).toHaveCount(0);
      await editor.getByLabel('画面描述', { exact: true }).fill('继续编辑的画面描述');
      await editor.getByRole('button', { name: '扩写', exact: true }).click();
      const summary = page.getByRole('dialog', { name: '简单描述', exact: true });
      await summary.getByLabel('简单描述', { exact: true }).fill('继续编辑的简单描述');
      await summary.getByRole('button', { name: '关闭简单描述', exact: true }).click();
      await dialog.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await card.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText('继续编辑的画面描述');
      await editor.getByRole('button', { name: '采纳', exact: true }).click();
      await expect(editor.locator('.image-asset-actions')).toContainText('已采纳');
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText('继续编辑的画面描述');
      await editor.getByRole('button', { name: '生成历史', exact: true }).click();
      const history = page.getByRole('dialog', { name: `生成历史 · ${asset.name}`, exact: true });
      await expect(
        history.getByRole('button', { name: '预览历史图片 1', exact: true }),
      ).toBeVisible();
      await history.locator('summary').filter({ hasText: '生成快照' }).click();
      await expect(history).toContainText('原画面描述');
      await page.getByRole('button', { name: `关闭生成历史 · ${asset.name}`, exact: true }).click();
      for (const width of [1920, 1280, 900, 700]) {
        await page.setViewportSize({ width, height: 1000 });
        await editor.getByLabel('画面描述', { exact: true }).scrollIntoViewIfNeeded();
        await expect(editor.getByLabel('画面描述', { exact: true })).toBeVisible();
        const composerBounds = await editor.locator('.image-description-composer').boundingBox();
        const previewBounds = await editor.locator('.image-stage').boundingBox();
        if (Math.abs(composerBounds!.x - previewBounds!.x) < 2) {
          expect(composerBounds!.y + composerBounds!.height).toBeLessThanOrEqual(previewBounds!.y);
        }
        const bounds = await dialog.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
        if (width > 760) expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(1001);
      }
      await page.setViewportSize({ width: 1280, height: 1000 });
      await dialog.getByRole('button', { name: '收起图片创作', exact: true }).click();
      const saved = await page.evaluate(async (assetId) => {
        const draft = await window.studio.assets.getDraft({ assetId });
        if (!draft.ok) throw Error(draft.error.message);
        return draft.value;
      }, asset.id);
      expect(saved.content).toMatchObject({
        brief: '继续编辑的简单描述',
        design: '继续编辑的画面描述',
      });
      const workspace = await page.evaluate(async (videoId) => {
        const result = await window.studio.videos.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, fixture.video.id);
      expect(workspace.assets.find((item) => item.id === asset.id)).toMatchObject({
        videoId: fixture.video.id,
        adoptedVersionId: version.id,
        design: '原画面描述',
      });
      expect(errors).toEqual([]);
    } finally {
      await application.close();
    }
  }));
