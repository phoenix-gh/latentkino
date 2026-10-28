import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

async function checkImageViewer(page: Page, dialog: Locator) {
  const viewport = dialog.locator('.image-viewer-viewport');
  const image = viewport.getByRole('img');
  await expect(image).toBeVisible();
  const nativeDragBlocked = await image.evaluate((element) => {
    const event = new DragEvent('dragstart', { bubbles: true, cancelable: true });
    return !element.dispatchEvent(event);
  });
  expect(nativeDragBlocked).toBe(true);
  await expect(viewport).toHaveAttribute('data-scale', '1.000');
  await viewport.hover();
  await page.mouse.wheel(0, -200);
  await expect
    .poll(async () => Number(await viewport.getAttribute('data-scale')))
    .toBeGreaterThan(1);
  const enlarged = Number(await viewport.getAttribute('data-scale'));
  await page.mouse.wheel(0, 100);
  await expect
    .poll(async () => Number(await viewport.getAttribute('data-scale')))
    .toBeLessThan(enlarged);
  const beforeDrag = await image.evaluate((element) => getComputedStyle(element).transform);
  const bounds = await viewport.boundingBox();
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await expect(viewport).toHaveAttribute('data-dragging', 'true');
  await page.mouse.move(bounds!.x + bounds!.width / 2 + 35, bounds!.y + bounds!.height / 2 + 20);
  await page.mouse.up();
  await expect(viewport).not.toHaveAttribute('data-dragging', 'true');
  await expect
    .poll(() => image.evaluate((element) => getComputedStyle(element).transform))
    .not.toBe(beforeDrag);
  await dialog.getByRole('button', { name: '适应窗口' }).click();
  await expect(viewport).toHaveAttribute('data-scale', '1.000');
  await expect(image).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await dialog.getByRole('button', { name: '放大图片' }).click();
  await expect(viewport).toHaveAttribute('data-scale', '1.250');
  await dialog.getByRole('button', { name: '缩小图片' }).click();
  await expect(viewport).toHaveAttribute('data-scale', '1.000');
}

test('asset editor and history image previews share zoom and fit controls', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '图片浏览角色',
      design: '角色描述',
      prompt: '',
    });
    await fixture.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      await page.getByRole('button', { name: '放大预览参考图' }).click();
      const preview = page.getByRole('dialog', { name: '参考图预览' });
      await checkImageViewer(page, preview);
      await preview.getByRole('button', { name: '关闭参考图预览' }).click();
      await page.getByRole('button', { name: '生成历史', exact: true }).click();
      const history = page.getByRole('dialog', { name: `生成历史 · ${asset.name}` });
      await history.getByRole('button', { name: '预览历史图片 1' }).click();
      const historicalPreview = page.getByRole('dialog', { name: '素材版本预览' });
      await checkImageViewer(page, historicalPreview);
    } finally {
      await app.close();
    }
  }));
