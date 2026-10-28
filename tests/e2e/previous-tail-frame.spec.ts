import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('a storyboard segment adopts the preceding adopted video tail frame as its first frame', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-tail-ui-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    assets = new AssetService(db, join(data, 'media')),
    p = ps.create({ name: 'tail preview' }),
    v = ps.createVideo({ projectId: p.id, title: 'two segments' }),
    first = ps.workspace(v.id).segments[0],
    second = ps.newSegment(v.id, 1, '下一段', 5, '第二段描述');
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
    projectId: p.id,
    videoId: v.id,
    segmentId: first.id,
    jobId: 'previous-job',
    fileId: file.id,
  });
  db.put(
    'segment',
    first.id,
    { ...first, description: '第一段描述', adoptedResultId: 'previous-result' },
    first.revision,
  );
  db.close();
  const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>,
    app = await electron.launch({
      ...(process.env.MK_STUDIO_TEST_EXE
        ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
        : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
      env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    // 第一段没有上一段，不提供尾帧。
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await expect(page.getByRole('button', { name: '使用上一段尾帧', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '编辑分镜 2：下一段', exact: true }).click();
    await page.getByRole('button', { name: '使用上一段尾帧', exact: true }).click();
    // 采用尾帧后回到视频标签，本段自动改为首帧生视频。
    await expect(page.getByLabel('最终提示词 · English')).toBeVisible();
    await expect(page.getByRole('radio', { name: '自动（首帧生视频）' })).toBeChecked();
    await expect(page.getByText(/生成方式：首帧生视频/)).toBeVisible();
  } finally {
    await closeDesktop(app);
  }
  const saved = openDatabase(join(data, 'studio.sqlite'));
  try {
    const segment = saved.require<any>('segment', second.id);
    expect(segment.generationMode).toBe('I2VA');
    expect(segment.references).toHaveLength(1);
    expect(segment.references[0].role).toBe('first_frame');
    const boardShot = saved.require<any>('board_shot', segment.planSource.boardShotId);
    expect(boardShot.adoptedVersionId).toBe(segment.references[0].assetVersionId);
  } finally {
    saved.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
