import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('多轨：添加视频轨、拖到 V2、右键删除并撤销、删除空轨道', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
    const adopted = await seedResult(f, segment.id, path);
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
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const rows = page.locator('.timeline-editor-edit-row');
      // 时间轴组件会多渲染一行占位，轨道数按左侧轨道标签计。
      const trackLabels = page.locator('.edit-track-labels [data-track]');
      const overlayClips = page.locator('.edit-timeline-clip.video2');
      await expect(trackLabels).toHaveCount(1);

      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加视频轨', exact: true }).click();
      await expect(page.locator('.edit-track-labels [data-track="video2"]')).toHaveText('V2');
      await expect(trackLabels).toHaveCount(2);

      // V2 在最上面一行。
      await page
        .getByRole('button', { name: '预览素材：开场 · 第 1 版' })
        .dragTo(rows.first(), { targetPosition: { x: 60, y: 30 } });
      await expect(overlayClips).toHaveCount(1);
      await expect(page.getByLabel('上层片段开始时间（秒）')).toBeVisible();
      await expect(page.locator('.edit-property-volume')).toContainText('0%');
      await expect(page.getByRole('button', { name: '前移', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '删除视频轨 V2' })).toBeDisabled();

      await overlayClips.first().click({ button: 'right' });
      await page
        .getByRole('menu', { name: '剪辑片段操作' })
        .getByRole('menuitem', { name: '删除', exact: true })
        .click();
      await expect(overlayClips).toHaveCount(0);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(overlayClips).toHaveCount(1);

      await overlayClips.first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await page.getByRole('button', { name: '删除视频轨 V2' }).click();
      await expect(trackLabels).toHaveCount(1);

      // 上层视频轨只能用「+」添加：拖到时间刻度区不会新建轨道，也不会放下片段。
      await page
        .getByRole('button', { name: '预览素材：开场 · 第 1 版' })
        .dragTo(page.locator('.timeline-editor-time-area'), { targetPosition: { x: 60, y: 10 } });
      await expect(trackLabels).toHaveCount(1);
      await expect(page.locator('.edit-timeline-clip')).toHaveCount(1);
      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加视频轨', exact: true }).click();
      await page
        .getByRole('button', { name: '预览素材：开场 · 第 1 版' })
        .dragTo(rows.first(), { targetPosition: { x: 60, y: 30 } });
      await expect(trackLabels).toHaveCount(2);
      await expect(overlayClips).toHaveCount(1);
      await expect(page.locator('.edit-property-volume')).toContainText('0%');

      // 菜单打开时按 Delete 删除、再撤销，之后左键点片段不应再弹出菜单。
      const clipMenu = page.getByRole('menu', { name: '剪辑片段操作' });
      await overlayClips.first().click({ button: 'right' });
      await expect(clipMenu).toBeVisible();
      await page.keyboard.press('Delete');
      await expect(overlayClips).toHaveCount(0);
      await expect(clipMenu).toHaveCount(0);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await overlayClips.first().click();
      await expect(clipMenu).toHaveCount(0);

      // 右键把 V1 片段移到 V2。
      const mainClips = page.locator('.edit-timeline-clip.video');
      await expect(mainClips).toHaveCount(1);
      await mainClips.first().click({ button: 'right' });
      await clipMenu.getByRole('menuitem', { name: '移到 V2', exact: true }).click();
      await expect(mainClips).toHaveCount(0);
      await expect(overlayClips).toHaveCount(2);

      // 鼠标直接把片段拖到别的轨道：V2 → V1，拖动中高亮目标轨道。
      async function dragClipTo(clip: typeof mainClips, x: number, y: number) {
        const box = await clip.boundingBox();
        if (!box) throw new Error('片段不可见');
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 25, box.y + box.height / 2, { steps: 3 });
        await page.mouse.move(x, y, { steps: 8 });
        await expect(page.locator('.edit-track-drop-target')).toBeVisible();
        await page.mouse.up();
        await expect(page.locator('.edit-track-drop-target')).toHaveCount(0);
      }
      const mainRowBox = await rows.nth(1).boundingBox();
      if (!mainRowBox) throw new Error('V1 轨道不可见');
      await dragClipTo(overlayClips.first(), mainRowBox.x + 30, mainRowBox.y + 30);
      await expect(mainClips).toHaveCount(1);
      await expect(overlayClips).toHaveCount(1);

      // 右键菜单不再提供「移到新视频轨」；用「+」加出 V3 后可以把片段拖进去。
      await mainClips.first().click({ button: 'right' });
      await expect(clipMenu.getByRole('menuitem', { name: '移到新视频轨' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加视频轨', exact: true }).click();
      await expect(trackLabels).toHaveCount(3);
      const topRowBox = await rows.first().boundingBox();
      if (!topRowBox) throw new Error('V3 轨道不可见');
      await dragClipTo(mainClips.first(), topRowBox.x + 30, topRowBox.y + 30);
      await expect(page.locator('.edit-timeline-clip.video3')).toHaveCount(1);
      await expect(mainClips).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
