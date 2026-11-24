import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { EditingService } from '../../src/features/editing/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { EditGraphic } from '../../src/features/editing/graphics';
import type { EditOutput } from '../../src/features/editing/types';

test('单次播放的 GIF 和动态 PNG 在监视器按入点循环，可暂停并倒拖到指定帧', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const videoId = fixture.video.id;
    const source = await editor.import({
      videoId,
      kind: 'video',
      path: await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
    });
    const graphics: EditGraphic[] = [];
    for (const format of ['gif', 'apng'] as const) {
      const path = join(fixture.root, format === 'gif' ? 'once.gif' : 'once.png');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-f',
        'lavfi',
        '-i',
        "color=lime:s=32x32:r=5,drawbox=c=yellow:t=fill:enable='eq(n,1)'",
        '-frames:v',
        '2',
        '-f',
        format,
        ...(format === 'gif'
          ? ['-loop', '-1', '-final_delay', '30']
          : ['-plays', '1', '-final_delay', '3/10']),
        path,
      ]);
      const image = await editor.importGraphicImage({ videoId, path });
      graphics.push({
        id: format,
        image,
        template: 'image',
        lines: [],
        startUs: 200000,
        endUs: 1000000,
        position: format === 'gif' ? 'top-left' : 'top-right',
      });
    }
    const saved = editor.save({
      ...editor.get(videoId).document,
      graphics,
      clips: [
        {
          id: 'main',
          track: 'video',
          sourceId: source.id,
          inUs: 0,
          outUs: 1000000,
          startUs: 0,
          volume: 1,
        },
      ],
    });
    const output = editor.render({ videoId, expectedRevision: saved.revision, purpose: 'export' });
    const result = () => fixture.db.require<EditOutput>('edit_output', output.id);
    await expect.poll(() => result().status, { timeout: 20000 }).toBe('succeeded');
    const rgb = join(fixture.root, 'export.rgb');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-i',
      fixture.assets.media.resolve(result().fileId!),
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      rgb,
    ]);
    const pixels = readFileSync(rgb);
    function exportedColors(frame: number) {
      return [10, 150].map((x) => {
        const offset = ((frame * 90 + 10) * 160 + x) * 3;
        return pixels[offset + 1] > 160 ? (pixels[offset] > 160 ? 'yellow' : 'green') : 'empty';
      });
    }
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const ruler = page.locator('.timeline-editor-time-area-interact');
      const pictures = page.locator('.edit-monitor canvas.edit-program-image');
      const colors = () =>
        pictures.evaluateAll((elements) =>
          elements.map((element) => {
            const pixel = (element as HTMLCanvasElement)
              .getContext('2d')!
              .getImageData(8, 8, 1, 1).data;
            return pixel[1] > 180 && pixel[3] === 255
              ? pixel[0] > 180
                ? 'yellow'
                : 'green'
              : 'empty';
          }),
        );
      // 绿帧 0.2 秒、黄帧 0.3 秒。0.75 秒已在第二轮，倒拖到 0.5 秒则回到第一轮。
      await ruler.click({ position: { x: 70, y: 10 } });
      expect(exportedColors(18)).toEqual(['green', 'green']);
      await expect.poll(colors).toEqual(exportedColors(18));
      await ruler.click({ position: { x: 50, y: 10 } });
      expect(exportedColors(12)).toEqual(['yellow', 'yellow']);
      await expect.poll(colors).toEqual(exportedColors(12));
      await page.waitForTimeout(450);
      expect(await colors()).toEqual(['yellow', 'yellow']);
      await ruler.click({ position: { x: 14, y: 10 } });
      await expect(pictures).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
