import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('video settings directly edit appearance and preserve custom ratio choices', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    fixture.db.put('video', fixture.video.id, {
      ...fixture.video,
      spec: { ...fixture.video.spec, aspectRatio: '21:9' },
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await expect(dialog.getByRole('tab')).toHaveCount(0);
      await expect(dialog.getByLabel('视频生成方案', { exact: true })).toHaveCount(0);
      await expect(dialog.getByLabel('当前分镜视频方案', { exact: true })).toHaveCount(0);
      await expect(dialog.getByText('环节模板', { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: '21:9', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await dialog.getByRole('button', { name: '9:16', exact: true }).click();
      await expect(dialog.getByRole('button', { name: '9:16', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      const savedRatio = await page.evaluate(async (videoId) => {
        const result = await window.studio.videos.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value.video.spec.aspectRatio;
      }, fixture.video.id);
      expect(savedRatio).toBe('9:16');
      const bounds = await dialog.boundingBox();
      expect(bounds!.width).toBeLessThanOrEqual(640);
      await dialog.screenshot({ path: '.cache/video-settings-appearance.png' });
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.locator('html')).toHaveClass(/dark/);
      await dialog.screenshot({ path: '.cache/video-settings-appearance-dark.png' });
      await page.setViewportSize({ width: 400, height: 620 });
      // Electron 后台窗口的样式重排晚于视口设置完成，等待可见尺寸稳定。
      await expect(dialog).toHaveCSS('width', '368px');
      const narrowBounds = await dialog.boundingBox();
      expect(narrowBounds!.x).toBeGreaterThanOrEqual(0);
      expect(narrowBounds!.x + narrowBounds!.width).toBeLessThanOrEqual(400);
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await dialog.screenshot({ path: '.cache/video-settings-appearance-narrow.png' });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (projectId) => {
        const projects = await window.studio.projects.list();
        if (!projects.ok) throw Error(projects.error.message);
        const project = projects.value.find((item) => item.id === projectId)!;
        const result = await window.studio.projects.save({ ...project, ratioLocked: true });
        if (!result.ok) throw Error(result.error.message);
      }, fixture.project.id);
      // 项目通过 API 修改后重新载入，确保弹窗收到最新锁定状态。
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      await expect(dialog.getByRole('button', { name: '9:16', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: '16:9', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: '16:9', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    } finally {
      await application.close();
    }
  }));
