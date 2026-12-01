import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
test('editing timeline trims, splits, undoes, imports music, previews, exports and reopens', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0],
      result = await seedResult(
        f,
        segment.id,
        await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        adoptedResultId: result.id,
        adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const music = join(f.root, 'music.wav'),
      exportPath = join(f.root, 'edited.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=1',
      music,
    ]);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.getByRole('heading', { name: '成片剪辑', exact: true })).toBeVisible();
      await expect(page.locator('.timeline-editor')).toBeVisible();
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(1);
      const handle = page.locator('.timeline-editor-action-right-stretch').first(),
        box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 20, box.y + 20, { steps: 8 });
      await page.mouse.up();
      const dragged = Number(await page.getByLabel('素材出点（秒）').inputValue());
      expect(dragged).toBeGreaterThan(0.6);
      expect(dragged).toBeLessThan(0.9);
      // 属性面板只显示到 0.01 秒；拖动结果与最近的帧相差不超过半个显示单位。
      expect(await page.getByLabel('素材出点（秒）').inputValue()).toMatch(/^\d+\.\d{2}$/);
      expect(Math.abs(dragged * 24 - Math.round(dragged * 24))).toBeLessThan(0.005 * 24 + 0.0001);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await page.getByLabel('素材出点（秒）').fill('0.75');
      await page.getByLabel('素材出点（秒）').press('Enter');
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(page.getByLabel('素材出点（秒）')).toHaveValue('1.00');
      await page.getByRole('button', { name: '重做剪辑' }).click();
      await expect(page.getByLabel('素材出点（秒）')).toHaveValue('0.75');
      const ruler = page.locator('.timeline-editor-time-area-interact');
      await ruler.click({ position: { x: 50, y: 10 } });
      // 分割改用快捷键 S（播放头在选中片段内部）。
      await page.keyboard.press('s');
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(2);
      await page.getByRole('button', { name: '前移', exact: true }).click();
      await page.keyboard.press('Delete');
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(1);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(2);
      await queueOpenDialog(app, { paths: [music] });
      await page.getByRole('button', { name: '导入素材', exact: true }).click();
      await page.getByRole('menuitem', { name: '导入音频', exact: true }).click();
      await page
        .getByLabel('音频素材：music.wav', { exact: true })
        .dragTo(page.locator('.timeline-editor-edit-row').nth(1), {
          targetPosition: { x: 20, y: 14 },
        });
      await expect(page.locator('.edit-timeline-clip.music')).toHaveCount(1);
      await page.getByLabel('音频开始时间（秒）').fill('0');
      await page.getByLabel('音频开始时间（秒）').press('Enter');
      await page.locator('.edit-timeline-clip.music').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '移到 音效', exact: true }).click();
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      // 实时播放：可见画面就绪后再暂停截图。
      await expect
        .poll(
          () =>
            page
              .locator('.edit-monitor video[data-visible="true"]')
              .evaluate((v) => (v as HTMLVideoElement).readyState),
          { timeout: 30000 },
        )
        .toBeGreaterThanOrEqual(2);
      for (const width of [1672, 1280]) {
        await page.setViewportSize({ width, height: 950 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({ path: `docs/verification/screenshots/editing-${width}.png` });
      }
      await page.getByRole('button', { name: '外观设置' }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: 'docs/verification/screenshots/editing-dark.png' });
      await queueSaveDialog(app, { path: exportPath });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      await expect.poll(() => existsSync(exportPath), { timeout: 30000 }).toBe(true);
      expect((await probeMedia(exportPath)).durationSeconds).toBeCloseTo(0.75, 1);
      const secondExport = join(f.root, 'edited-again.mp4');
      await queueSaveDialog(app, { path: secondExport });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      await expect.poll(() => existsSync(secondExport)).toBe(true);
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      await expect(page.getByText('制作已完成', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '查看成片', exact: true }).click();
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(2);
      await expect(page.locator('.edit-timeline-clip.sfx')).toHaveCount(1);
      await page.getByLabel('素材出点（秒）').fill('0.7');
      await page.getByLabel('素材出点（秒）').press('Enter');
      await page.evaluate(async (videoId) => {
        const before = await window.studio.editing.get({ videoId });
        if (!before.ok) throw Error(before.error.message);
        const doc = before.value.document;
        const saved = await window.studio.editing.save({
          ...doc,
          clips: doc.clips.map((c, i) => (i === 0 ? { ...c, volume: 0.2 } : c)),
        });
        if (!saved.ok) throw Error(saved.error.message);
      }, f.video.id);
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('剪辑工程已更新');
      const preserved = await page.evaluate(async (videoId) => {
        const s = await window.studio.editing.get({ videoId });
        if (!s.ok) throw Error(s.error.message);
        return s.value.document.clips[0].volume;
      }, f.video.id);
      expect(preserved).toBe(0.2);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
test('long editing timeline scrolls and the preview fits desktop and compact windows', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const clip = join(f.root, 'forest.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-loop',
      '1',
      '-i',
      resolve('tests/fixtures/visuals/forest.png'),
      '-t',
      '6',
      '-vf',
      'scale=160:90',
      '-r',
      '24',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    for (let i = 0; i < 5; i++) {
      const s = i
          ? f.projects.newSegment(f.video.id, i, `林间行进 ${i + 1}`, 6)
          : f.projects.workspace(f.video.id).segments[0],
        r = await seedResult(f, s.id, clip);
      f.db.put(
        'segment',
        s.id,
        {
          ...s,
          title: `林间行进 ${i + 1}`,
          adoptedResultId: r.id,
          adoptedSelection: { resultId: r.id, inUs: 0, outUs: 6000000 },
          continuityState: 'confirmed',
        },
        s.revision,
      );
    }
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(5);
      // 时间轴超出宽度出现横向滚动条时，轨道区不能因滚动条占位而可以上下滚动。
      const editGrid = page
        .locator('.edit-timeline-body .timeline-editor-edit-area .ReactVirtualized__Grid')
        .first();
      expect(await editGrid.evaluate((grid) => grid.scrollWidth > grid.clientWidth)).toBe(true);
      expect(await editGrid.evaluate((grid) => getComputedStyle(grid).overflowY)).toBe('hidden');
      // 普通鼠标滚轮（纵向滚动）在时间轴上改为左右滚动。
      await page.locator('.edit-timeline-clip.video').first().hover();
      await page.mouse.wheel(0, 300);
      await expect.poll(() => editGrid.evaluate((grid) => grid.scrollLeft)).toBeGreaterThan(0);
      await page.mouse.wheel(0, -300);
      await expect.poll(() => editGrid.evaluate((grid) => grid.scrollLeft)).toBe(0);
      // 刻度线与轨道格子线之间不能有断层：刻度区下沿紧贴轨道区上沿。
      const timeArea = (await page
        .locator('.edit-timeline-body .timeline-editor-time-area')
        .boundingBox())!;
      const editArea = (await page
        .locator('.edit-timeline-body .timeline-editor-edit-area')
        .boundingBox())!;
      expect(Math.abs(editArea.y - (timeArea.y + timeArea.height))).toBeLessThan(1);
      // 打开时会同时探测多段素材；曾因读取进程输出不完整而误报「素材无法播放」（提示约在 1 秒内出现）。
      await page.waitForTimeout(1500);
      await expect(page.getByText('素材无法播放', { exact: false })).toHaveCount(0);
      // 实时播放：可见画面就绪后再暂停截图。
      await expect
        .poll(
          () =>
            page
              .locator('.edit-monitor video[data-visible="true"]')
              .evaluate((v) => (v as HTMLVideoElement).readyState),
          { timeout: 30000 },
        )
        .toBeGreaterThanOrEqual(2);
      for (const width of [1672, 1280]) {
        await page.setViewportSize({ width, height: 950 });
        const monitor = (await page.locator('.edit-monitor').boundingBox())!,
          timeline = (await page.locator('.edit-timeline-panel').boundingBox())!;
        expect(monitor.height).toBeGreaterThan(200);
        expect(timeline.y + timeline.height).toBeLessThanOrEqual(950);
        await page.screenshot({
          path: `docs/verification/screenshots/editing-overview-${width}.png`,
        });
      }
      const grid = page.locator('.timeline-editor-edit-area .ReactVirtualized__Grid');
      await grid.evaluate((el) => (el.scrollLeft = 1500));
      await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBeGreaterThan(1000);
      await page.getByRole('button', { name: '外观设置' }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: 'docs/verification/screenshots/editing-overview-dark.png' });
    } finally {
      await app.close();
    }
  }));
