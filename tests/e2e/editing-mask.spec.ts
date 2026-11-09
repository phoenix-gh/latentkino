import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { probeMedia } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';

test('片段遮罩：选圆形，监视器画面带遮罩，拖动轮廓改位置，撤销，导出时长不变', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(150000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );

    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const clip = page.locator('.edit-timeline-clip.video').first();
      await clip.click({ position: { x: 30, y: 20 } });

      const properties = page.locator('.edit-properties');
      await properties
        .getByRole('radiogroup', { name: '遮罩形状' })
        .getByRole('radio', { name: '圆形' })
        .click();
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');

      // 遮罩图生成后，V1 视频元素带上 CSS 遮罩。
      // V1 有两个轮流播放的视频元素，检查正在显示的那个。
      const visibleMask = () =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLVideoElement>(
              '.edit-program-stage video[data-track="video"]',
            ),
          ]
            .filter((node) => node.style.visibility === 'visible')
            .map((node) => node.style.maskImage)
            .join(''),
        );
      await expect.poll(visibleMask, { timeout: 15000 }).toContain('url(');
      // CSS 遮罩图按 CORS 方式加载，加载失败会把整个画面遮黑；按亮度取遮罩才有形状。
      const maskLoad = await page.evaluate(async () => {
        const video = [
          ...document.querySelectorAll<HTMLVideoElement>(
            '.edit-program-stage video[data-track="video"]',
          ),
        ].find((node) => node.style.visibility === 'visible')!;
        const url = /url\("(.+)"\)/.exec(video.style.maskImage)![1];
        // 带 crossOrigin 的图片与 CSS 遮罩一样走 CORS 加载，并同受 img-src 约束。
        const loaded = await new Promise<boolean>((resolve) => {
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.onload = () => resolve(true);
          image.onerror = () => resolve(false);
          image.src = url;
        });
        return { ok: loaded, mode: video.style.maskMode };
      });
      expect(maskLoad).toEqual({ ok: true, mode: 'luminance' });
      // 实际画面：片段是纯红色，圆形遮罩里面露出红色，角落被遮掉。
      const stage = page.locator('.edit-program-stage');
      await expect
        .poll(async () => pixelSamples(page, await stage.screenshot()), { timeout: 10000 })
        .toEqual({ center: 'red', corner: 'black' });

      // 换成白色底色：形状外立即变白，不用重新生成遮罩图。
      await properties
        .getByRole('radiogroup', { name: '遮罩底色' })
        .getByRole('radio', { name: '白色' })
        .click();
      await expect
        .poll(async () => pixelSamples(page, await stage.screenshot()), { timeout: 10000 })
        .toEqual({ center: 'red', corner: 'white' });

      // 在监视器上把轮廓往右拖，水平位置变大。
      const outline = page.getByRole('slider', { name: '遮罩位置' });
      const box = (await outline.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      const horizontal = properties.getByLabel('遮罩水平位置');
      await expect.poll(async () => Number(await horizontal.inputValue())).toBeGreaterThan(0.55);

      // 撤销拖动、底色和形状，回到没有遮罩。
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(outline).toHaveCount(0);

      // 重新加圆形遮罩并导出，时长不变（避开停在第一次点击处的播放头）。
      await clip.click({ position: { x: 12, y: 20 } });
      await properties
        .getByRole('radiogroup', { name: '遮罩形状' })
        .getByRole('radio', { name: '圆形' })
        .click();
      const exportPath = join(f.root, 'masked.mp4');
      await queueSaveDialog(app, { path: exportPath });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      await expect.poll(() => existsSync(exportPath), { timeout: 60000 }).toBe(true);
      await expect
        .poll(async () => (await probeMedia(exportPath)).durationSeconds, { timeout: 10000 })
        .toBeCloseTo(1, 1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));

// 在页面里用画布解码截图，取画面中心和左上角附近的像素，归为红（片段画面）、黑、白或其他。
async function pixelSamples(page: Page, screenshot: Buffer) {
  return page.evaluate(
    async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const colorAt = (x: number, y: number) => {
        const [red, green, blue] = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        if (red > 150 && green < 80 && blue < 80) return 'red';
        if (Math.max(red, green, blue) < 40) return 'black';
        if (Math.min(red, green, blue) > 215) return 'white';
        return 'other';
      };
      return {
        center: colorAt(canvas.width / 2, canvas.height / 2),
        corner: colorAt(canvas.width * 0.05, canvas.height * 0.05),
      };
    },
    `data:image/png;base64,${screenshot.toString('base64')}`,
  );
}
