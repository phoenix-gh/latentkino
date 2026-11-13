/**
 * 分镜段视频版本按钮：只显示最近 3 个和已采用的版本，更早的版本从“历史”里查看。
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

test('视频版本只显示最近 3 个和已采用的', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-video-versions-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'versions' });
  const video = projects.createVideo({ projectId: project.id, title: 'versions video' });
  const store = new MediaStore(db, join(data, 'media'));
  const [segment] = seedStoryboard(
    db,
    projects,
    new AssetService(db, join(data, 'media')),
    video.id,
    [
      {
        title: '一段',
        description: '女孩推门',
        seconds: 2,
        shots: [{ start: 0, end: 2, text: '推门' }],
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
    '0.5',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    fixture,
  ]);
  const file = await store.importFile(fixture);
  for (let number = 1; number <= 6; number += 1)
    db.put('result', `r${number}`, {
      projectId: project.id,
      videoId: video.id,
      segmentId: segment.id,
      jobId: 'job',
      fileId: file.id,
    });
  db.put('segment', segment.id, { ...segment, adoptedResultId: 'r2' }, segment.revision);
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
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    const buttons = page.getByRole('button', { name: /^预览视频版本/ });
    await expect(buttons).toHaveText(['v2', 'v4', 'v5', 'v6']);
    // 默认预览已采用的版本。
    await expect(page.getByRole('button', { name: '预览视频版本 2', exact: true })).toHaveClass(
      /selected/,
    );
    const resolution = page.getByLabel('视频实际分辨率');
    await expect(resolution).toHaveText('320 × 180');
    const stageBox = await page.locator('.board-video-stage').boundingBox();
    const resolutionBox = await resolution.boundingBox();
    expect(resolutionBox!.x - stageBox!.x).toBeGreaterThanOrEqual(0);
    expect(resolutionBox!.x - stageBox!.x).toBeLessThan(20);
    expect(resolutionBox!.y - stageBox!.y).toBeGreaterThanOrEqual(0);
    expect(resolutionBox!.y - stageBox!.y).toBeLessThan(20);
    await page.getByRole('button', { name: '预览视频版本 6', exact: true }).click();
    await expect(resolution).toHaveText('320 × 180');
    await page
      .locator('.board-video-versions')
      .screenshot({ path: 'docs/verification/screenshots/video-versions.png' });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
