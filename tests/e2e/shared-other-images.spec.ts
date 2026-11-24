import { test, expect } from '@playwright/test';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Video } from '../../src/shared/domain';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';

test('共享图片批量导入失败后保留选择，重试和重复导入都释放暂存记录', async () =>
  withContinuousFixture(async (fixture) => {
    const projectId = fixture.project.id;
    const videoId = fixture.video.id;
    const first = fixture.assets.create({ projectId, type: 'other', name: '底图' });
    await fixture.assets.addVersion(first.id, resolve('tests/fixtures/visuals/forest.png'));
    const second = fixture.assets.create({ projectId, type: 'other', name: '叠图' });
    const broken = join(fixture.root, 'broken.png');
    writeFileSync(broken, 'invalid image');
    const version = await fixture.assets.addVersion(second.id, broken);
    const staged = () => fixture.db.list('edit_canvas_render', videoId);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      const open = page.getByRole('button', { name: '从项目共享导入', exact: true });
      const picker = page.getByRole('dialog', { name: '从项目共享导入' });
      const confirm = picker.getByRole('button', { name: '确定导入' });
      const overlay = picker.getByRole('button', { name: '选择共享图文：叠图' });
      const localCards = page.locator('.edit-graphic-asset:not(.shared)');
      await open.click();
      await picker.getByRole('button', { name: '选择共享图文：底图' }).click();
      await overlay.click();
      await confirm.click();
      await expect(
        page.locator('[data-sonner-toast]').filter({ hasText: /无法读取图片尺寸|视频处理失败/ }),
      ).toBeVisible();
      await expect(page.locator('.inline-error')).toHaveCount(0);
      await expect(picker.getByText('已选 2 个')).toBeVisible();
      await expect(localCards).toHaveCount(0);
      await expect.poll(staged).toHaveLength(0);

      copyFileSync(
        resolve('tests/fixtures/visuals/character.png'),
        fixture.assets.media.resolve(version.fileId),
      );
      await confirm.click();
      await expect(picker).toHaveCount(0);
      await expect(localCards).toHaveCount(2);
      await expect.poll(staged).toHaveLength(0);
      await open.click();
      await overlay.click();
      await confirm.click();
      await expect(localCards).toHaveCount(3);
      await expect.poll(staged).toHaveLength(0);
    } finally {
      await app.close();
    }
  }));

test('上传其他图片，在封面和剪辑图文轨复用同一个版本', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const video = fixture.video;
    fixture.db.put('video', video.id, { ...video, productionMode: 'storyboard' }, video.revision);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await selectOption(page.getByLabel('上传素材类型'), 'other');
      await queueOpenDialog(app, { paths: [resolve('tests/fixtures/visuals/forest.png')] });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      const card = page.locator('.asset-card').filter({ hasText: 'forest' });
      await expect(card).toContainText('其他');
      await card.getByRole('button', { name: '编辑素材 forest' }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      await editor.getByRole('button', { name: '采纳', exact: true }).click();
      await expect(editor.getByText('已采纳', { exact: true }).first()).toBeVisible();
      const library = fixture.assets.list(fixture.project.id);
      const fileId = library.versions.find(
        (version) => version.id === library.assets[0].adoptedVersionId,
      )!.fileId;

      await page.getByRole('button', { name: '发布视频', exact: true }).click();
      await page.getByRole('tab', { name: '元素' }).click();
      await page.getByRole('button', { name: '添加图片' }).click();
      await page.getByRole('menuitem', { name: '项目素材' }).click();
      await expect(page.getByRole('heading', { name: '其他', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'forest', exact: true }).click();
      await expect
        .poll(() => fixture.db.require<Video>('video', video.id).cover?.elements)
        .toContainEqual(expect.objectContaining({ kind: 'image', fileId }));

      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '从项目共享导入' }).click();
      const picker = page.getByRole('dialog', { name: '从项目共享导入' });
      await queueOpenDialog(app, { paths: [resolve('tests/fixtures/visuals/character.png')] });
      await page.evaluate(async (projectId) => {
        const result = await window.studio.images.upload({ projectId, type: 'other' });
        if (!result.ok) throw Error(result.error.message);
      }, fixture.project.id);
      await expect(picker.getByRole('button', { name: '选择共享图文：character' })).toBeVisible();
      await picker.getByRole('button', { name: '选择共享图文：forest' }).click();
      await picker.getByRole('button', { name: '确定导入' }).click();
      await page.getByRole('button', { name: '图文素材：图片 forest' }).dblclick();
      await page.getByRole('button', { name: '保存剪辑' }).click();
      await expect(page.getByRole('button', { name: '保存剪辑' })).toBeDisabled();
      const graphics = await page.evaluate(async (videoId) => {
        const result = await window.studio.editing.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value.document.graphics;
      }, video.id);
      expect(graphics).toContainEqual(
        expect.objectContaining({ template: 'image', image: expect.objectContaining({ fileId }) }),
      );
    } finally {
      await app.close();
    }
  }));
