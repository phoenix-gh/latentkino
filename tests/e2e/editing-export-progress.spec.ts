import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

// 一段 10 分钟的素材铺满 V1、成片 1920×1080：导出要花一会儿，来得及看进度、收起和取消。
async function longEdit(f: Fixture) {
  const video = f.db.require<any>('video', f.video.id);
  f.db.put(
    'video',
    video.id,
    { ...video, spec: { ...video.spec, width: 1920, height: 1080 } },
    video.revision,
  );
  const [segment] = f.projects.workspace(f.video.id).segments;
  const result = await seedResult(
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
  const longPath = join(f.root, 'long.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=24:d=600',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=600',
    '-shortest',
    '-pix_fmt',
    'yuv420p',
    longPath,
  ]);
  const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
  const state = editor.get(f.video.id);
  const long = await editor.import({ videoId: f.video.id, path: longPath, kind: 'video' });
  editor.save({
    ...state.document,
    clips: [{ ...state.document.clips[0], sourceId: long.id, inUs: 0, outUs: 600_000_000 }],
  });
}

test('导出成片：弹出进度框显示进度，可以收起在后台继续，再打开后取消导出', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(180000);
    await longEdit(f);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('button', { name: '导出成片', exact: true }).click();

      const dialog = page.getByRole('dialog', { name: '正在导出成片' });
      await expect(dialog).toBeVisible();
      const bar = dialog.getByRole('progressbar', { name: '导出进度' });
      await expect
        .poll(async () => Number(await bar.getAttribute('aria-valuenow')), { timeout: 60000 })
        .toBeGreaterThan(0);

      // 收起：弹窗关闭，顶部按钮显示进度；点它重新打开。
      await dialog.getByRole('button', { name: '在后台继续' }).click();
      await expect(dialog).toHaveCount(0);
      const running = page.getByRole('button', { name: /^导出中 \d+%$/ });
      await expect(running).toBeVisible();
      await running.click();
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: '取消导出' }).click();
      await expect(page.getByText('已取消导出。')).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: '导出成片', exact: true })).toBeEnabled();
      await expect(page.getByRole('alert')).toHaveCount(0);
      const status = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.outputs.map((output) => output.status);
      }, f.video.id);
      expect(status).toEqual(['cancelled']);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
