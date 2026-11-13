import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('素材栏只放工作素材，从版本弹窗加入其他版本，截取插入、替换并拖入时间轴', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
    await seedResult(f, segment.id, path);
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
      const library = page.locator('.edit-library');
      const videoClips = page.locator('.edit-timeline-clip.video');

      // 素材栏只放采用版本，卡片名称为段落序号加版本；其他版本从弹窗选进来。
      await expect(library.locator('.edit-source-name', { hasText: '01 · 第 2 版' })).toBeVisible();
      await expect(page.getByRole('button', { name: '预览素材：开场 · 第 2 版' })).toBeVisible();
      const firstTake = page.getByRole('button', { name: '预览素材：开场 · 第 1 版' });
      await expect(firstTake).toHaveCount(0);
      await expect(videoClips).toHaveCount(1);
      const appendAdopted = page.getByRole('button', { name: '按分镜补入主轨', exact: true });
      await expect(appendAdopted).toBeDisabled();
      await videoClips.first().click();
      await page.keyboard.press('Delete');
      await expect(videoClips).toHaveCount(0);
      await expect(appendAdopted).toBeEnabled();
      await appendAdopted.click();
      await expect(videoClips).toHaveCount(1);
      await expect(videoClips.first()).toHaveAccessibleName('选择剪辑片段：开场 · 第 2 版');
      await expect(appendAdopted).toBeDisabled();
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await expect(videoClips).toHaveCount(0);
      await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
      await expect(videoClips).toHaveCount(1);
      await page.getByRole('button', { name: '选择版本：01 · 开场', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '选择生成版本' });
      await expect(
        dialog.getByRole('checkbox', { name: '选择版本：开场 · 第 2 版' }),
      ).toBeDisabled();
      await dialog.getByRole('checkbox', { name: '选择版本：开场 · 第 1 版' }).check();
      await dialog.getByRole('button', { name: '加入素材栏' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(firstTake).toBeVisible();
      await expect(firstTake).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: '移出素材栏：开场 · 第 1 版' })).toBeVisible();

      // 在素材监视器里截取第 1 版的中间一段，插入到采用版本之后。
      const scrubber = page.getByRole('slider', { name: '素材播放位置' });
      const box = (await scrubber.boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
      await page.keyboard.press('i');
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
      await page.keyboard.press('o');
      await expect(page.getByLabel('入点时间')).toHaveText('00:00.25');
      await expect(page.getByLabel('出点时间')).toHaveText('00:00.75');
      await expect(page.getByLabel('选区长度')).toHaveText('0.50 秒');
      await page.getByRole('button', { name: '插入到时间轴：开场 · 第 1 版' }).click();
      await expect(videoClips).toHaveCount(2);
      await expect(videoClips.nth(1)).toHaveAccessibleName('选择剪辑片段：开场 · 第 1 版');
      await expect(page.getByLabel('素材入点（秒）')).toHaveValue('0.25');
      await expect(page.getByLabel('素材出点（秒）')).toHaveValue('0.75');
      // 选区把手：聚焦出点把手按左方向键，出点提前一帧（24 fps），选区长度跟着变。
      await page.getByRole('slider', { name: '出点位置' }).press('ArrowLeft');
      await expect(page.getByLabel('出点时间')).toHaveText('00:00.71');
      await expect(page.getByLabel('选区长度')).toHaveText('0.46 秒');
      const locate = page.getByRole('button', { name: '在时间轴上定位：开场 · 第 1 版' });
      await expect(locate).toHaveText('已用 ×1');
      // 时间轴在用的素材不能移出素材栏。
      await expect(page.getByRole('button', { name: '移出素材栏：开场 · 第 1 版' })).toHaveCount(0);

      // 选中第一个片段，用第 1 版整段替换，片段数量不变。
      await videoClips.first().click();
      await expect(page.getByRole('button', { name: '成片', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await firstTake.click();
      await page.getByRole('button', { name: '替换选中片段' }).click();
      await expect(videoClips).toHaveCount(2);
      await expect(videoClips.first()).toHaveAccessibleName('选择剪辑片段：开场 · 第 1 版');
      await expect(locate).toHaveText('已用 ×2');
      // 点「已用 ×2」在时间轴上依次定位两处：选中片段，播放头移到片段开头。
      const selectedClip = page.locator('.edit-timeline-clip.video.selected');
      await locate.click();
      await expect(selectedClip).toHaveCount(1);
      await expect(videoClips.first()).toHaveClass(/selected/);
      await expect(page.getByText('第 1 处，共 2 处')).toBeVisible();
      await expect(page.locator('.edit-track-labels > div').first()).toHaveText('00:00.00');
      await locate.click();
      await expect(videoClips.nth(1)).toHaveClass(/selected/);
      await expect(page.getByText('第 2 处，共 2 处')).toBeVisible();
      // 播放头跟着移到第二处片段的开头（时间轴左上角的当前时间不再是 0）。
      await expect(page.locator('.edit-track-labels > div').first()).not.toHaveText('00:00.00');

      // 把采用版本拖到视频轨最前面，按落点插入。
      await page
        .getByRole('button', { name: '预览素材：开场 · 第 2 版' })
        .dragTo(page.locator('.timeline-editor-edit-row').first(), {
          targetPosition: { x: 12, y: 30 },
        });
      await expect(videoClips).toHaveCount(3);
      await expect(videoClips.first()).toHaveAccessibleName('选择剪辑片段：开场 · 第 2 版');
      await expect(page.getByRole('button', { name: /添加素材/ })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
