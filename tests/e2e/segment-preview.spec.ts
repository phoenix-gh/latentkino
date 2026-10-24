import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { MediaStore } from '../../src/storage/media-store';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('segment cards show adopted or latest video thumbnails and open playable previews', async () => {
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
  db.put(
    'segment',
    s.id,
    { ...s, title: '采用段落', description: 'original draft', adoptedResultId: 'adopted' },
    s.revision,
  );
  const second = db.put(
    'segment',
    'second',
    { ...s, id: 'second', order: 1, title: '未采用段落' },
    0,
    v.id,
  ).data;
  for (const [id, segmentId, fileId] of [
    ['adopted', s.id, file.id],
    ['latest', s.id, other.id],
    ['unadopted', second.id, other.id],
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
    await page.getByRole('button', { name: '生成方案', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '预览段落：采用段落', exact: true }).locator('img'),
    ).toBeVisible();
    await expect
      .poll(() =>
        page
          .getByRole('button', { name: '预览段落：采用段落', exact: true })
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    const tile = page
      .locator('.segment-card')
      .filter({ has: page.getByRole('button', { name: '预览段落：采用段落', exact: true }) });
    const geometry = await tile.evaluate((card) => {
      const outer = card.getBoundingClientRect(),
        rect = (selector: string) => card.querySelector(selector)!.getBoundingClientRect(),
        image = rect('img'),
        seconds = rect('.segment-card-seconds'),
        status = rect('.segment-card-status'),
        title = rect('.segment-select strong');
      return {
        imageWidth: Math.abs(image.width - outer.width),
        imageHeight: Math.abs(image.height - outer.height),
        secondsLeft: seconds.left - outer.left,
        secondsTop: seconds.top - outer.top,
        statusRight: outer.right - status.right,
        statusTop: status.top - outer.top,
        titleBottom: outer.bottom - title.bottom,
      };
    });
    expect(geometry.imageWidth).toBeLessThanOrEqual(2);
    expect(geometry.imageHeight).toBeLessThanOrEqual(2);
    for (const gap of [
      geometry.secondsLeft,
      geometry.secondsTop,
      geometry.statusRight,
      geometry.statusTop,
      geometry.titleBottom,
    ])
      expect(gap).toBeLessThanOrEqual(18);
    await page.getByRole('button', { name: '选择段落：未采用段落', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '选择段落：未采用段落', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '选择段落：采用段落', exact: true }).click();
    for (const theme of ['浅色', '深色']) {
      await page.getByRole('button', { name: '外观设置', exact: true }).click();
      await page.getByRole('menuitemradio', { name: theme, exact: true }).click();
      const card = page.getByRole('button', { name: '预览段落：采用段落', exact: true });
      const overlayAlpha = () =>
        card.locator('.segment-play').evaluate((element) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = getComputedStyle(element).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          return ctx.getImageData(0, 0, 1, 1).data[3];
        });
      await page.mouse.move(1, 1);
      expect(await overlayAlpha()).toBeLessThan(255);
      await card.hover();
      expect(await overlayAlpha()).toBeLessThan(255);
      await tile.screenshot({
        path: join(
          tmpdir(),
          theme === '浅色' ? 'mk-card-thumbnail-light.png' : 'mk-card-thumbnail-dark.png',
        ),
      });
    }
    await page.getByLabel('镜头描述', { exact: true }).fill('unsaved text');
    await page.getByRole('button', { name: '预览段落：采用段落', exact: true }).click();
    const player = page.locator('video.full-preview');
    await expect(player).toHaveAttribute('src', `studio-media://media/${file.id}`);
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(320);
    await page.getByRole('button', { name: '关闭结果预览' }).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toHaveValue('unsaved text');
    await page.getByRole('button', { name: '预览段落：未采用段落', exact: true }).click();
    await expect(player).toHaveAttribute('src', `studio-media://media/${other.id}`);
    await page.getByRole('button', { name: '关闭结果预览' }).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toHaveValue('unsaved text');
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
