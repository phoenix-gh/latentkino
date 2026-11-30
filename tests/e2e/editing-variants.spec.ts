import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { probeMedia } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';

test('多版式剪辑：新增 9:16 版式、独立画幅切换、保存重载与批量导出', async () =>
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
          outUs: 1_000_000,
          startUs: 0,
          volume: 1,
        },
      ],
      subtitles: [{ id: 'line', startUs: 0, endUs: 1_000_000, text: 'Hello!' }],
    });

    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();

      // 一键新增 9:16 版式
      await page.getByRole('button', { name: '9:16 版式', exact: true }).click();

      const variantBar = page.getByRole('group', { name: '成片版式' });
      const landscapeTab = variantBar.getByRole('button', { name: '16:9', exact: true });
      const portraitTab = variantBar.getByRole('button', { name: '9:16', exact: true });
      await expect(landscapeTab).toHaveAttribute('aria-pressed', 'false');
      await expect(portraitTab).toHaveAttribute('aria-pressed', 'true');

      // 打开画布设置确认 9:16 已生效
      await page.getByRole('button', { name: '画布设置', exact: true }).click();
      const ratioSelect = page.getByRole('combobox', { name: '输出画幅' });
      await expect(ratioSelect).toContainText('9:16');

      // 在 9:16 版式中隐藏字幕轨：预览字幕消失
      await expect(page.locator('.edit-program-subtitle')).toBeVisible();
      await page.getByRole('button', { name: '隐藏字幕轨', exact: true }).click();
      await expect(page.locator('.edit-program-subtitle')).toBeHidden();

      // 切回 16:9，画布设置同步切回跟随制作画幅，原文轨仍然可见
      await landscapeTab.click();
      await expect(landscapeTab).toHaveAttribute('aria-pressed', 'true');
      await expect(ratioSelect).toContainText('跟随制作画幅（16:9）');
      await expect(page.locator('.edit-program-subtitle')).toBeVisible();

      // 保存并验证批量导出两个版式
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByText('已保存', { exact: true })).toBeVisible();

      const out16x9 = join(fixture.root, 'out-16x9.mp4');
      const out9x16 = join(fixture.root, 'out-9x16.mp4');
      await queueSaveDialog(app, { path: out16x9 });
      await queueSaveDialog(app, { path: out9x16 });

      await page.getByRole('button', { name: '更多导出', exact: true }).click();
      await page.getByRole('menuitem', { name: '导出全部版式' }).click();

      await expect.poll(() => existsSync(out16x9), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => existsSync(out9x16), { timeout: 20_000 }).toBe(true);

      const info16x9 = await probeMedia(out16x9);
      const info9x16 = await probeMedia(out9x16);
      expect(info16x9.width).toBeGreaterThan(info16x9.height!);
      expect(info9x16.height).toBeGreaterThan(info9x16.width!);

      // 删除版式需要确认：取消保留，确认后移除
      await variantBar.getByRole('button', { name: '删除版式 9:16', exact: true }).click();
      const confirmDialog = page.getByRole('alertdialog');
      await expect(confirmDialog).toContainText('确定删除“9:16”版式吗？');
      await confirmDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(portraitTab).toBeVisible();

      await variantBar.getByRole('button', { name: '删除版式 9:16', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '删除', exact: true })
        .click();
      await expect(variantBar).toBeHidden();
    } finally {
      await app.close();
    }
  }));
