import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('切换视频和重启后恢复选中片段，播放头回到开头', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    fixture.projects.createVideo({
      projectId: fixture.project.id,
      title: '第二个视频',
      brief: '切换目标',
      productionMode: 'continuous',
    });
    const first = fixture.projects.workspace(fixture.video.id).segments[0];
    const second = fixture.projects.newSegment(fixture.video.id, 1, '第二个片段', 1, '第二段');
    const path = await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false });
    const firstResult = await seedResult(fixture, first.id, path);
    const secondResult = await seedResult(fixture, second.id, path);
    fixture.db.put(
      'segment',
      first.id,
      {
        ...first,
        title: '第一个片段',
        adoptedResultId: firstResult.id,
        adoptedSelection: { resultId: firstResult.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      first.revision,
    );
    fixture.db.put(
      'segment',
      second.id,
      {
        ...second,
        adoptedResultId: secondResult.id,
        adoptedSelection: { resultId: secondResult.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      second.revision,
    );
    let app = await launchDesktop(fixture.root);
    try {
      let page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const target = page.getByRole('button', { name: '选择剪辑片段：第二个片段' });
      await target.focus();
      await target.press('Enter');
      await expect(target).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: '下一帧' }).click();
      await expect(page.locator('.edit-time')).not.toContainText('00:00.00 /');
      // 切换到其他视频再切回，播放头应回到开头，不恢复上次播放位置。
      await page.getByRole('button', { name: '第二个视频', exact: true }).click();
      await page.getByRole('button', { name: fixture.video.title, exact: true }).click();
      await expect(page.getByRole('button', { name: '选择剪辑片段：第二个片段' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.locator('.edit-time')).toContainText('00:00.00 /');
      await page.getByRole('button', { name: '下一帧' }).click();
      await expect(page.locator('.edit-time')).not.toContainText('00:00.00 /');
      const savedTime = await page.evaluate(
        (videoId) => localStorage.getItem(`editing-position:${videoId}`),
        fixture.video.id,
      );
      expect(savedTime).toBeNull();
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await app.close();
      app = await launchDesktop(fixture.root);
      page = await app.firstWindow();
      await expect(page.getByRole('button', { name: '选择剪辑片段：第二个片段' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.locator('.edit-time')).toContainText('00:00.00 /');
      // Ctrl + 滚轮可放大缩小时间轴并同步更新缩放滑块与本地偏好。
      const zoomSlider = page.getByLabel('时间轴缩放', { exact: true });
      const initialZoom = Number(await zoomSlider.inputValue());
      const timelineBody = page.locator('.edit-timeline-body');
      await timelineBody.dispatchEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true });
      const zoomedIn = Number(await zoomSlider.inputValue());
      expect(zoomedIn).toBeGreaterThan(initialZoom);
      await timelineBody.dispatchEvent('wheel', { ctrlKey: true, deltaY: 100, cancelable: true });
      const zoomedOut = Number(await zoomSlider.inputValue());
      expect(zoomedOut).toBeLessThan(zoomedIn);
      const savedZoom = await page.evaluate(
        (videoId) => localStorage.getItem(`editing.timelineZoom.${videoId}`),
        fixture.video.id,
      );
      expect(Number(savedZoom)).toBe(zoomedOut);
      // 去掉 W/S 快捷键：聚焦视频列表按 s/w 不再切换视频。
      const firstVideoButton = page.locator('.video-nav button', { hasText: fixture.video.title });
      const secondVideoButton = page.locator('.video-nav button', { hasText: '第二个视频' });
      await firstVideoButton.focus();
      await page.keyboard.press('s');
      await expect(firstVideoButton).toHaveClass(/active/);
      await page.keyboard.press('w');
      await expect(firstVideoButton).toHaveClass(/active/);
      // 在制作步骤页面，Ctrl+↑/↓ 可全局切换视频（无需聚焦视频列表）。
      await page.locator('.edit-timeline-body').click();
      await page.keyboard.press('Control+ArrowDown');
      await expect(secondVideoButton).toHaveClass(/active/);
      await page.keyboard.press('Control+ArrowUp');
      await expect(firstVideoButton).toHaveClass(/active/);
      await expect(page.locator('.edit-time')).toContainText('00:00.00 /');
      // 成片剪辑里 Ctrl + 左右箭头可加快或减慢预览播放倍速。
      const playbackRateSelect = page.getByRole('combobox', { name: '预览播放倍速' });
      await expect(playbackRateSelect).toContainText('1×');
      await page.keyboard.press('Control+ArrowRight');
      await expect(playbackRateSelect).toContainText('1.25×');
      await page.keyboard.press('Control+ArrowLeft');
      await expect(playbackRateSelect).toContainText('1×');
      await page.keyboard.press('Control+ArrowLeft');
      await expect(playbackRateSelect).toContainText('0.75×');
      // 离开制作步骤页面（如视频列表）后，Ctrl+↑/↓ 不应切换视频。
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      await page.keyboard.press('Control+ArrowDown');
      await expect(firstVideoButton).toHaveClass(/active/);
    } finally {
      await app.close();
    }
  }));
