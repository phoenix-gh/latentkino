import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('upgrade saves drafts and keeps the same asset selected and editable after reload', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    f.db.put('video', f.video.id, { ...f.video, productionMode: 'storyboard' }, f.video.revision);
    const asset = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'character',
      name: '升级测试角色',
      description: 'Original',
      prompt: 'Original portrait',
    });
    const version = await f.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    f.assets.save({ ...asset, adoptedVersionId: version.id });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      const card = page.locator('.ea-card').filter({ hasText: asset.name });
      await card.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true });
      const details = editor.getByRole('tab', { name: '素材设定', exact: true });
      if (await details.isVisible()) await details.click();
      await editor.getByLabel('图片提示词', { exact: true }).fill('Draft saved during promotion');
      await editor.getByRole('button', { name: '更多素材操作', exact: true }).click();
      await page.getByRole('menuitem', { name: '升级为共享素材', exact: true }).click();
      await expect(
        page.getByText('已升级为共享素材，版本和本集引用已保留。', { exact: true }),
      ).toBeVisible();
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('共享素材 · 本集使用');
      await expect(card).toContainText('已采用');
      await expect(editor.getByRole('button', { name: '保存素材', exact: true })).toBeVisible();
      await editor.getByLabel('图片提示词', { exact: true }).fill('Edited after promotion');
      await editor.getByRole('button', { name: '保存素材', exact: true }).click();
      await expect(editor.getByText('已保存', { exact: true })).toBeVisible();
      const saved = await page.evaluate(
        async ({ videoId, projectId }) => {
          const workspace = await window.studio.videos.get({ videoId }),
            library = await window.studio.assets.list({ projectId });
          if (!workspace.ok || !library.ok) throw Error('Cannot read assets');
          return { workspace: workspace.value, library: library.value };
        },
        { videoId: f.video.id, projectId: f.project.id },
      );
      expect(saved.workspace.assets.filter((a) => a.name === asset.name)).toHaveLength(1);
      expect(saved.library.assets.find((a) => a.id === asset.id)).toMatchObject({
        prompt: 'Edited after promotion',
        originVideoId: f.video.id,
        adoptedVersionId: version.id,
      });
      expect(saved.library.versions).toContainEqual(version);
      await page.reload();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await expect(card).toContainText('共享素材 · 本集使用');
      await card.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      if (await details.isVisible()) await details.click();
      await expect(editor.getByLabel('图片提示词', { exact: true })).toHaveValue(
        'Edited after promotion',
      );
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
