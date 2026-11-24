import { expect, test } from '@playwright/test';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { DEFAULT_CANVAS } from '../../src/features/editing/output-canvas';
import { launchDesktop } from './helpers/desktop';

test('竖屏剪辑优先给中间预览留空间，放大后仍能编辑字幕和控制播放', async () =>
  withContinuousFixture(async (fixture) => {
    const videoId = fixture.video.id;
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const source = await editor.import({
      videoId,
      kind: 'video',
      path: await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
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
      canvas: { ...DEFAULT_CANVAS, ratio: '9:16' },
      subtitles: [{ id: 'line', startUs: 0, endUs: 1000000, text: 'Hello!' }],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1672, height: 976 });
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.locator('.edit-timeline-clip.subtitle').first().click();
      const preview = page.getByRole('region', { name: '剪辑预览' });
      const stage = preview.locator('.edit-program-stage');
      const upper = page.locator('.edit-upper');
      const properties = page.locator('.edit-properties');
      const tracks = page.locator('.edit-timeline-body');
      const normal = (await stage.boundingBox())!;
      const previewBox = (await preview.boundingBox())!;
      expect(previewBox.width / (await upper.boundingBox())!.width).toBeGreaterThan(0.5);
      expect(normal.height / previewBox.height).toBeGreaterThan(0.98);
      const modeButtons = (await preview.getByRole('group', { name: '监视器' }).boundingBox())!;
      const resizeButton = preview.getByRole('button', { name: '放大预览' });
      expect(modeButtons.x + modeButtons.width).toBeLessThan(normal.x);
      expect((await resizeButton.boundingBox())!.x).toBeGreaterThan(normal.x + normal.width);
      expect((await properties.boundingBox())!.width).toBeLessThan(380);
      await expect(properties.getByRole('textbox')).toHaveValue('Hello!');
      await resizeButton.click();
      await expect(tracks).toBeHidden();
      const enlarged = (await stage.boundingBox())!;
      expect(enlarged.width).toBeGreaterThan(normal.width * 1.15);
      expect(enlarged.width / enlarged.height).toBeCloseTo(9 / 16, 2);
      await expect(properties.getByRole('textbox')).toHaveValue('Hello!');
      await expect(page.getByRole('button', { name: '播放剪辑预览' })).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(tracks).toBeVisible();
      expect((await stage.boundingBox())!.width).toBeCloseTo(normal.width, 0);
      await page.setViewportSize({ width: 1100, height: 800 });
      await expect(properties.getByRole('textbox')).toBeInViewport();
      expect(
        await page
          .locator('.main-workspace')
          .evaluate((workspace) => workspace.scrollWidth <= workspace.clientWidth),
      ).toBe(true);
    } finally {
      await app.close();
    }
  }));
