import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { withContinuousFixture, seedResult } from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('预览倍速同步播放头和媒体，播放中可切换且不改动片段速度', async () =>
  withContinuousFixture(async (fixture) => {
    const sourcePath = join(fixture.root, 'long-preview.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=160x90:r=24:d=60',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=60',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      sourcePath,
    ]);
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const result = await seedResult(fixture, segment.id, sourcePath);
    fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        adoptedResultId: result.id,
        adoptedSelection: { resultId: result.id, inUs: 0, outUs: 60000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const editDocument = editor.get(fixture.video.id).document;
    const saved = editor.save({
      ...editDocument,
      clips: editDocument.clips.map((clip) => ({ ...clip, speed: 1.5 })),
    });
    const app = await launchDesktop(fixture.root);
    try {
      // 倍速需要按真实时间测量；仅显示隔离测试窗口，避免隐藏窗口把 rAF 降到每秒一次。
      await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.setBackgroundThrottling(false);
          window.show();
        }
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const rate = page.getByRole('combobox', { name: '预览播放倍速' });
      await expect(rate).toContainText('1×');
      await selectOption(rate, '2');
      await page.getByRole('button', { name: '播放剪辑预览', exact: true }).click();
      const visibleVideo = page.locator('.edit-monitor video[data-visible="true"]');
      await expect
        .poll(() => visibleVideo.evaluate((element) => (element as HTMLVideoElement).playbackRate))
        .toBe(3);
      await expect
        .poll(() => visibleVideo.evaluate((element) => (element as HTMLVideoElement).readyState))
        .toBeGreaterThanOrEqual(3);
      await expect
        .poll(() => visibleVideo.evaluate((element) => (element as HTMLVideoElement).currentTime))
        .toBeGreaterThan(1);
      // 测量播放头相对真实时间的推进，避免只改媒体速度、时间轴仍按原速走。
      const ratio = await page.evaluate(async () => {
        function timelineSeconds() {
          const text = document
            .querySelector('.edit-timeline-transport .edit-time')!
            .textContent!.split('/')[0]
            .trim();
          const [minutes, seconds] = text.split(':').map(Number);
          return minutes * 60 + seconds;
        }
        const start = timelineSeconds();
        const wall = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return (timelineSeconds() - start) / ((performance.now() - wall) / 1000);
      });
      expect(ratio).toBeGreaterThan(1.5);
      expect(ratio).toBeLessThan(2.5);
      await selectOption(rate, '0.5');
      await expect
        .poll(() => visibleVideo.evaluate((element) => (element as HTMLVideoElement).playbackRate))
        .toBe(0.75);
      await expect(page.getByRole('button', { name: '暂停预览', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '暂停预览', exact: true }).click();
      await selectOption(rate, '1');
      await expect
        .poll(() => visibleVideo.evaluate((element) => (element as HTMLVideoElement).playbackRate))
        .toBe(1.5);
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const after = await page.evaluate(async (videoId) => {
        const response = await window.studio.editing.get({ videoId });
        if (!response.ok) throw new Error(response.error.message);
        return response.value.document;
      }, fixture.video.id);
      expect(after).toEqual(saved);
    } finally {
      await app.close();
    }
  }));
