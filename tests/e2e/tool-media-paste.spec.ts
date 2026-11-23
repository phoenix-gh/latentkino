import { expect, test, type Page } from '@playwright/test';
import { basename } from 'node:path';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

/** 构造截图和系统文件两种粘贴事件，隔离测试不改动用户的系统剪贴板。 */
async function pasteScreenshots(page: Page, names: string[]) {
  await page.evaluate(async (names) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const transfer = new DataTransfer();
    for (const name of names) transfer.items.add(new File([png], name, { type: 'image/png' }));
    (document.activeElement ?? document.body).dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }),
    );
  }, names);
}

async function verifyImagePreview(page: Page, name: string) {
  const thumbnail = page.getByRole('button', { name: `查看大图 ${name}`, exact: true });
  const src = await thumbnail.locator('img').getAttribute('src');
  expect(src).toBeTruthy();
  await thumbnail.click();
  const preview = page.getByRole('dialog', { name: `素材预览：${name}`, exact: true });
  await expect(preview.getByRole('img', { name, exact: true })).toHaveAttribute('src', src!);
  await preview.getByRole('button', { name: '放大图片' }).click();
  await expect(preview.getByLabel('缩放比例')).toHaveText('125%');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
}

test('工具箱粘贴素材后可查看参考图和首尾帧原图，保留文字粘贴', async () =>
  withContinuousFixture(async (fixture) => {
    const videoPath = await createFrameFixture({
      directory: fixture.root,
      kind: 'cfr',
      audio: false,
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('tab', { name: '工具箱', exact: true }).click();
      const prompt = page.getByLabel('视频提示词', { exact: true });
      await prompt.focus();
      await pasteScreenshots(page, ['截图.png']);
      await expect(page.getByRole('radio', { name: '参考', exact: true })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect(page.locator('.h3-media-card img')).toHaveCount(1);
      await verifyImagePreview(page, '截图.png');
      await expect(prompt).toHaveText('');
      await prompt.evaluate((element) => {
        const clipboard = new DataTransfer();
        clipboard.setData('text/plain', '保留提示词');
        element.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: clipboard,
          }),
        );
      });
      await expect(prompt).toContainText('保留提示词');

      await page.evaluate(() => {
        const source = document.createElement('input');
        source.type = 'file';
        source.id = 'clipboard-fixture';
        document.body.appendChild(source);
      });
      const source = page.locator('#clipboard-fixture');
      await source.setInputFiles(videoPath);
      await source.evaluate((input) => {
        const file = (input as HTMLInputElement).files![0];
        if (!window.studio.desktop.filePath(file)) throw new Error('缺少系统文件路径');
        const transfer = new DataTransfer();
        transfer.items.add(file);
        document.body.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }),
        );
        input.remove();
      });
      await expect(page.locator('.h3-media-card video')).toHaveCount(1);
      await expect(page.locator('.h3-media-caption').last()).toContainText(basename(videoPath));

      await page.getByRole('radio', { name: '首尾帧', exact: true }).click();
      await pasteScreenshots(page, ['开头.png', '结尾.png']);
      await expect(page.locator('.h3-media-number')).toHaveText(['首帧', '尾帧']);
      await verifyImagePreview(page, '开头.png');
      await verifyImagePreview(page, '结尾.png');

      await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
      const imagePrompt = page.getByLabel('图片提示词', { exact: true });
      await imagePrompt.fill('原有描述');
      await pasteScreenshots(page, ['图片参考.png']);
      await expect(page.getByRole('img', { name: '图片参考.png' })).toBeVisible();
      await expect(imagePrompt).toHaveValue('原有描述');
      await page.getByRole('button', { name: '添加参考素材' }).click();
      await pasteScreenshots(page, ['第二张.png']);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('img', { name: '第二张.png' })).toBeVisible();
      await verifyImagePreview(page, '第二张.png');
      await page.getByRole('button', { name: '移除参考图片 2', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: '查看大图 图片参考.png', exact: true }),
      ).toBeVisible();
    } finally {
      await app.close();
    }
  }));
