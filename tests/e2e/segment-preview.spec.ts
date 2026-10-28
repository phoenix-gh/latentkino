import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { MediaStore } from '../../src/storage/media-store';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('the video tab plays the adopted result by default and switches between versions', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-card-preview-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: 'preview' }),
    v = ps.createVideo({ projectId: p.id, title: 'preview video' }),
    s = ps.workspace(v.id).segments[0],
    store = new MediaStore(db, join(data, 'media'));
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
  const file = await store.importFile(fixture),
    other = await store.importFile(fixture);
  // 旧版直接规划的两个段落：打开分镜时自动挂接为两个分镜段。
  db.put(
    'segment',
    s.id,
    { ...s, title: '采用段落', description: 'original draft', adoptedResultId: 'adopted' },
    s.revision,
  );
  const secondShot = ps.newShot(v.id, 1, '第二段');
  db.put(
    'segment',
    'second',
    {
      ...s,
      id: 'second',
      shotId: secondShot.id,
      order: 1,
      title: '未采用段落',
      description: '第二段',
    },
    0,
    v.id,
  );
  for (const [id, segmentId, fileId] of [
    ['adopted', s.id, file.id],
    ['latest', s.id, other.id],
    ['unadopted', 'second', other.id],
  ])
    db.put('result', id, { projectId: p.id, videoId: v.id, segmentId, jobId: 'job', fileId });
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
    const player = page.getByLabel('分镜段视频预览');
    await expect(player).toHaveAttribute('src', `studio-media://media/${file.id}`);
    await expect
      .poll(() => player.evaluate((video: HTMLVideoElement) => video.videoWidth))
      .toBe(320);
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toHaveCount(0);
    // 未保存的分镜段修改在切换视频版本时保留。
    const description = page.getByRole('textbox', { name: '画面描述', exact: true });
    await description.fill('unsaved text');
    const versions = page.getByRole('button', { name: /^预览视频版本/ });
    await expect(versions).toHaveCount(2);
    const unadoptedVersion = versions.filter({ hasNot: page.getByLabel('已采用') });
    await unadoptedVersion.click();
    await expect(player).toHaveAttribute('src', `studio-media://media/${other.id}`);
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible();
    await expect(description).toHaveText('unsaved text');
    await page.getByRole('button', { name: '编辑分镜 2：未采用段落', exact: true }).click();
    await expect(player).toHaveAttribute('src', `studio-media://media/${other.id}`);
    await expect(page.getByRole('tab', { name: /视频.*待采用/ })).toBeVisible();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
