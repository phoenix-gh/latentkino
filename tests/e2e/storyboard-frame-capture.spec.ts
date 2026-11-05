import { closeDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('从上一分镜段已采用的视频截取一帧，加入当前分镜段参考图', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-frame-capture-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(data, 'media'));
  const project = projects.create({ name: 'frame capture' });
  const video = projects.createVideo({ projectId: project.id, title: 'two segments' });
  const [first, second] = seedStoryboard(db, projects, assets, video.id, [
    {
      title: '冲上崖顶',
      description: '第一段描述',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '冲上崖顶' }],
    },
    {
      title: '下一段',
      description: '第二段描述',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '跃出崖沿' }],
    },
  ]);
  const clip = join(data, 'fixture.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=24',
    '-t',
    '0.5',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  const file = await assets.media.importFile(clip);
  db.put('job', 'previous-job', { status: 'succeeded', snapshot: {} });
  db.put('result', 'previous-result', {
    projectId: project.id,
    videoId: video.id,
    segmentId: first.id,
    jobId: 'previous-job',
    fileId: file.id,
  });
  db.put('segment', first.id, { ...first, adoptedResultId: 'previous-result' }, first.revision);
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value),
  ) as Record<string, string>;
  const app = await electron.launch({
    ...(process.env.MK_STUDIO_TEST_EXE
      ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await page.getByRole('button', { name: '编辑分镜 2：下一段', exact: true }).click();
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '选择分镜引用素材', exact: true });
    // 默认来源是上一段，截取后作为参考图加入，并在素材列表里标为截取画面。
    await expect(picker.getByLabel('截取画面的来源分镜段')).toContainText('冲上崖顶');
    await expect(picker.getByLabel('截取画面的视频')).toBeVisible();
    await picker.getByRole('button', { name: '截取当前帧加入参考图', exact: true }).click();
    const captured = picker.locator('article').filter({ hasText: '截取画面' });
    await expect(captured).toContainText('冲上崖顶 ·');
    await expect(captured.getByRole('button', { pressed: true })).toContainText('图1');
    await picker.getByRole('button', { name: '完成选择', exact: true }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
  } finally {
    await closeDesktop(app);
  }
  const saved = openDatabase(join(data, 'studio.sqlite'));
  try {
    const segment = saved.require<any>('segment', second.id);
    const boardShot = saved.require<any>('board_shot', segment.planSource.boardShotId);
    expect(boardShot.referenceVersionIds).toHaveLength(1);
    const version = saved.require<any>('asset_version', boardShot.referenceVersionIds[0]);
    const asset = saved.require<any>('asset', version.assetId);
    expect(asset.type).toBe('frame');
    expect(asset.name).toMatch(/^冲上崖顶 · \d+\.\d{2} 秒$/);
    expect(asset.description).not.toContain('previous-result');
    expect(version.sourceResultId).toBe('previous-result');
    // 截取的画面只是参考图，不写进规划素材名称。
    expect(boardShot.assetNames ?? []).not.toContain(asset.name);
  } finally {
    saved.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
