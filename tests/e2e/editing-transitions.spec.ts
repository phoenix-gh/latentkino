import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { probeMedia } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';

test('转场：在接缝加闪白和“嗖”，监视器在接缝处变白，可撤销，导出时长不变', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(150000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    // 两个 1 秒片段首尾相接，接缝在 1 秒。
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    const doc = editor.get(f.video.id).document;
    editor.save({ ...doc, clips: [doc.clips[0], { ...doc.clips[0], id: 'second' }] });

    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const videoClips = page.locator('.edit-timeline-clip.video');
      await expect(videoClips).toHaveCount(2);

      const seam = videoClips.nth(0).getByRole('button', { name: '添加转场' });
      await videoClips.nth(0).hover();
      // 转场菱形跨在接缝上：中心与前一段右边缘、后一段左边缘对齐。
      const handleBox = (await seam.boundingBox())!;
      const leftBox = (await videoClips.nth(0).boundingBox())!;
      const rightBox = (await videoClips.nth(1).boundingBox())!;
      const handleCenter = handleBox.x + handleBox.width / 2;
      expect(Math.abs(handleCenter - (leftBox.x + leftBox.width))).toBeLessThan(2);
      expect(Math.abs(handleCenter - rightBox.x)).toBeLessThan(3);
      await seam.click();
      const properties = page.locator('.edit-properties');
      await expect(properties).toContainText('转场');
      await properties.getByRole('radio', { name: '闪白' }).click();
      await properties.getByRole('radio', { name: '嗖' }).click();
      await expect(properties.getByRole('button', { name: '试听' })).toBeEnabled();
      const marked = videoClips.nth(0).getByRole('button', { name: '转场：闪白' });
      await expect(marked).toHaveText('白');
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');

      // 播放头放到接缝：监视器上白色层接近不透明。
      const ruler = page.locator('.timeline-editor-time-area-interact');
      const rulerBox = (await ruler.boundingBox())!;
      const clipBox = (await videoClips.nth(0).boundingBox())!;
      await ruler.click({
        position: { x: clipBox.x + clipBox.width - rulerBox.x - 0.5, y: 5 },
      });
      const layer = page.locator('.edit-program-transition');
      await expect(layer).toHaveAttribute('data-color', 'white');
      expect(
        Number(await layer.evaluate((node) => getComputedStyle(node).opacity)),
      ).toBeGreaterThan(0.8);

      // 撤销两步（音效、类型）回到没有转场。
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(videoClips.nth(0).getByRole('button', { name: '添加转场' })).toHaveCount(1);
      await expect(layer).toHaveCount(0);

      // 右键“添加转场”加回默认闪白，导出成片时长仍是 2 秒。
      await videoClips.nth(0).click({ button: 'right', position: { x: 30, y: 20 } });
      await page.getByRole('menuitem', { name: '添加转场', exact: true }).click();
      await expect(marked).toHaveText('白');
      const exportPath = join(f.root, 'with-transition.mp4');
      await queueSaveDialog(app, { path: exportPath });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      await expect.poll(() => existsSync(exportPath), { timeout: 60000 }).toBe(true);
      expect((await probeMedia(exportPath)).durationSeconds).toBeCloseTo(2, 1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
