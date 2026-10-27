import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('I2VA picker uses the preceding adopted video tail frame, including an unsaved mode change', async () => {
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
  db.put('segment', first.id, { ...first, adoptedResultId: 'previous-result' }, first.revision);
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
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await page.locator('.segment-select').nth(1).click();
    await selectOption(page.getByLabel('当前段生成类型'), 'I2VA');
    await page.getByLabel('镜头描述', { exact: true }).fill('尚未保存的镜头描述');
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '使用上一段尾帧', exact: true }).click();
    await expect(page.getByLabel('参考 1 用途')).toHaveAttribute('data-value', 'first_frame');
    await expect(page.locator('.picker-card.selected img')).toBeVisible();
    await page.getByRole('button', { name: '使用所选素材 · 1', exact: true }).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toHaveValue('尚未保存的镜头描述');
    await expect(page.locator('.reference-strip img')).toBeVisible();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '使用上一段尾帧', exact: true }).click();
    await expect(page.getByLabel('参考 1 用途')).toHaveAttribute('data-value', 'first_frame');
    await expect(page.getByLabel('参考 2 用途')).toHaveCount(0);
    await page.getByRole('button', { name: '使用所选素材 · 1', exact: true }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
  } finally {
    await closeDesktop(app);
  }
  const saved = openDatabase(join(data, 'studio.sqlite'));
  try {
    const segment = saved.require<any>('segment', second.id);
    expect(segment.references).toHaveLength(1);
    expect(segment.references[0].role).toBe('first_frame');
    expect(
      saved.require<any>('asset_version', segment.references[0].assetVersionId).sourceResultId,
    ).toBe('previous-result');
    expect(saved.list('asset')).toHaveLength(1);
  } finally {
    saved.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
