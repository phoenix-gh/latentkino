import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { probeMedia, resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';

test('空时间轴也能打开、收起并重新打开画布设置', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const settings = page.getByRole('button', { name: '画布设置', exact: true });
      const ratio = page.getByRole('combobox', { name: '输出画幅' });
      await settings.click();
      await expect(ratio).toBeFocused();
      await expect(ratio).toBeInViewport();
      await selectOption(ratio, '9:16');
      await settings.click();
      await expect(ratio).toBeHidden();
      await settings.click();
      await expect(ratio).toBeFocused();
      await expect(ratio).toContainText('9:16');
    } finally {
      await app.close();
    }
  }));

test('画布设置：横屏转竖屏，直接拖动画面，撤销重做并导出', async () =>
  withContinuousFixture(async (fixture) => {
    const videoId = fixture.video.id;
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const source = await editor.import({
      videoId,
      kind: 'video',
      path: await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
    });
    editor.save({
      ...editor.get(videoId).document,
      clips: [
        {
          id: 'main',
          sourceId: source.id,
          track: 'video',
          inUs: 0,
          outUs: 1000000,
          startUs: 0,
          volume: 1,
        },
      ],
      subtitles: [{ id: 'line', startUs: 0, endUs: 1000000, text: 'Hello!' }],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const settings = page.getByRole('button', { name: '画布设置', exact: true });
      const clipProperties = page
        .locator('.edit-properties')
        .getByText('视频片段', { exact: true });
      await expect(clipProperties).toBeVisible();
      await settings.click();
      await expect(page.getByRole('combobox', { name: '输出画幅' })).toBeFocused();
      await settings.click();
      await expect(clipProperties).toBeVisible();
      await settings.click();
      await selectOption(page.getByRole('combobox', { name: '输出画幅' }), '9:16');
      await expect(page.getByText('90 × 160', { exact: true })).toBeVisible();
      const stage = page.locator('.edit-program-stage');
      const stageBox = (await stage.boundingBox())!;
      expect(stageBox.width / stageBox.height).toBeCloseTo(9 / 16, 2);
      const picture = stage.locator('.edit-video-frame');
      const scale = page.getByRole('spinbutton', { name: '缩放（%）' });
      await scale.fill('80');
      await scale.press('Enter');
      const box = (await picture.boundingBox())!;
      expect(box.width / stageBox.width).toBeCloseTo(0.8, 2);
      const subtitle = stage.locator('.edit-program-subtitle');
      await expect(subtitle).toBeVisible();
      const subtitleBefore = await subtitle.boundingBox();
      const vertical = page.getByRole('spinbutton', { name: '垂直位置（%）' });
      const centerX = box.x + box.width / 2;
      const centerY = box.y + box.height / 2;
      await page.mouse.move(centerX, centerY);
      await page.mouse.down();
      await page.mouse.move(centerX, stageBox.y + 1, { steps: 5 });
      await page.mouse.up();
      await expect(vertical).toHaveValue('0');
      expect((await picture.boundingBox())!.y).toBeCloseTo(stageBox.y, 0);
      expect(await subtitle.boundingBox()).toEqual(subtitleBefore);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(vertical).toHaveValue('50');
      await page.getByRole('button', { name: '重做剪辑' }).click();
      await expect(vertical).toHaveValue('0');
      const destination = join(fixture.root, 'portrait.mp4');
      await queueSaveDialog(app, { path: destination });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      await expect.poll(() => existsSync(destination), { timeout: 30000 }).toBe(true);
      expect(await probeMedia(destination)).toMatchObject({ width: 90, height: 160 });
      // 视频已经移到最上方，下半幅黑底上的亮色像素只能来自烧录字幕。
      const lowerHalf = join(fixture.root, 'caption.gray');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-ss',
        '0.25',
        '-i',
        destination,
        '-frames:v',
        '1',
        '-vf',
        'crop=iw:ih/2:0:ih/2,format=gray',
        '-f',
        'rawvideo',
        lowerHalf,
      ]);
      expect(Math.max(...readFileSync(lowerHalf))).toBeGreaterThan(115);
      expect(editor.get(videoId).document.canvas).toMatchObject({
        ratio: '9:16',
        scale: 0.8,
        y: 0,
      });
    } finally {
      await app.close();
    }
  }));
