/**
 * 镜头列表里时间下方的播放按钮：在右侧视频预览里从这个镜头的开始时间播到结束时间。
 * 右侧停在分镜图栏时会切回视频栏；还没有视频的分镜段按钮不可用。
 */
import { closeDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { AssetService } from '../../src/features/assets/service';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { MediaStore } from '../../src/storage/media-store';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('点击镜头时间下方的播放按钮，视频预览只播放这个镜头的时间区间', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-shot-playback-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'playback' });
  const video = projects.createVideo({ projectId: project.id, title: 'playback video' });
  const store = new MediaStore(db, join(data, 'media'));
  const [segment] = seedStoryboard(
    db,
    projects,
    new AssetService(db, join(data, 'media')),
    video.id,
    [
      {
        title: '有视频的段落',
        description: '两个镜头',
        seconds: 3,
        shots: [
          { start: 0, end: 1, text: '女孩推门' },
          { start: 1, end: 2, text: '女孩回头' },
          { start: 2, end: 3, text: '门关上' },
        ],
      },
      {
        title: '没有视频的段落',
        description: '第二段',
        seconds: 2,
        shots: [{ start: 0, end: 2, text: '走进森林' }],
      },
    ],
  );
  const fixture = join(data, 'fixture.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=320x180:r=24',
    '-t',
    '3',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    fixture,
  ]);
  const file = await store.importFile(fixture);
  db.put('segment', segment.id, { ...segment, adoptedResultId: 'adopted' }, segment.revision);
  db.put('result', 'adopted', {
    projectId: project.id,
    videoId: video.id,
    segmentId: segment.id,
    jobId: 'job',
    fileId: file.id,
  });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const app = await electron.launch({
    ...(process.env.MK_STUDIO_TEST_EXE
      ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    // 先停在分镜图栏，播放时应切回视频栏。
    await page.getByRole('tab', { name: /分镜图/ }).click();
    const play = page.getByRole('button', { name: '播放镜头 2', exact: true });
    await expect(play).toBeEnabled();
    // 按钮放在时间框下方，与时间框同宽居中。
    const times = page.getByRole('listitem', { name: '镜头 2' }).locator('.shot-timeline-times');
    const endInput = page.getByLabel('镜头 2 结束（秒）', { exact: true });
    const endBox = await endInput.boundingBox();
    const playBox = await play.boundingBox();
    const timesBox = await times.boundingBox();
    expect(playBox!.y).toBeGreaterThanOrEqual(endBox!.y + endBox!.height);
    expect(playBox!.y + playBox!.height).toBeLessThanOrEqual(timesBox!.y + timesBox!.height + 1);
    await page
      .locator('.board-content')
      .screenshot({ path: 'docs/verification/screenshots/shot-playback.png' });
    await play.click();
    await expect(page.getByRole('tab', { name: /视频/ })).toHaveAttribute('aria-selected', 'true');
    const player = page.getByLabel('分镜段视频预览');
    await expect
      .poll(() => player.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(1);
    await expect
      .poll(() => player.evaluate((element: HTMLVideoElement) => element.paused), {
        timeout: 5000,
      })
      .toBe(true);
    const stoppedAt = await player.evaluate((element: HTMLVideoElement) => element.currentTime);
    expect(stoppedAt).toBeGreaterThanOrEqual(1.9);
    expect(stoppedAt).toBeLessThan(2.2);
    await page.getByRole('button', { name: '编辑分镜 2：没有视频的段落', exact: true }).click();
    await expect(page.getByRole('button', { name: '播放镜头 1', exact: true })).toBeDisabled();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
