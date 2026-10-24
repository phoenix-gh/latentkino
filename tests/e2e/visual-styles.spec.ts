import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { launchDesktop } from './helpers/desktop';

test('manage reusable styles and apply an editable copy without changing other videos', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(180000);
    new PromptPresetService(f.db).initializeVideo(f.video.id);
    const sibling = f.projects.createVideo({
      projectId: f.project.id,
      title: '分镜测试',
      brief: '小猫散步',
    });
    new PromptPresetService(f.db).initializeVideo(sibling.id);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频风格', exact: true }).click();
      await page.getByRole('button', { name: '新增风格', exact: true }).click();
      let editor = page.getByRole('dialog', { name: '新增风格预设', exact: true });
      await editor.getByLabel('风格名称', { exact: true }).fill('温暖毛毡');
      await editor.getByLabel('风格描述', { exact: true }).fill('毛毡纤维，暖色柔光。');
      await editor.getByRole('button', { name: '保存风格预设', exact: true }).click();
      const card = page.getByRole('region', { name: '风格：温暖毛毡', exact: true });
      await expect(card).toBeVisible();
      await card.getByRole('button', { name: '复制', exact: true }).click();
      editor = page.getByRole('dialog', { name: '新增风格预设', exact: true });
      await expect(editor.getByLabel('风格名称', { exact: true })).toHaveValue('温暖毛毡 副本');
      await editor.getByRole('button', { name: '保存风格预设', exact: true }).click();
      await expect(
        page.getByRole('region', { name: '风格：温暖毛毡 副本', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: f.video.title, exact: true }).click();
      await page.getByLabel('文字创意', { exact: true }).fill('尚未保存的创意');
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByLabel('选择风格', { exact: true }).selectOption({ label: '温暖毛毡' });
      await dialog
        .getByLabel('当前视频风格描述', { exact: true })
        .fill('毛毡纤维，暖色柔光，蓝色背景。');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(page.getByLabel('文字创意', { exact: true })).toHaveValue('尚未保存的创意');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频风格', exact: true }).click();
      await card.getByRole('button', { name: '编辑', exact: true }).click();
      editor = page.getByRole('dialog', { name: '编辑风格预设', exact: true });
      await expect(editor.getByLabel('风格描述', { exact: true })).toHaveValue(
        '毛毡纤维，暖色柔光。',
      );
      await editor.getByLabel('风格描述', { exact: true }).fill('毛毡纤维，冷色光。');
      await editor.getByRole('button', { name: '保存风格预设', exact: true }).click();
      page.once('dialog', (d) => d.accept());
      await card.getByRole('button', { name: '删除', exact: true }).click();
      await expect(card).toHaveCount(0);
      await page.getByRole('button', { name: f.video.title, exact: true }).click();
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '毛毡纤维，暖色柔光，蓝色背景。',
      );
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
      await dialog.screenshot({ path: '.cache/visual-style-video.png' });
      await dialog.getByRole('button', { name: '新增风格', exact: true }).click();
      editor = page.getByRole('dialog', { name: '新增风格预设', exact: true });
      await editor.getByLabel('风格名称', { exact: true }).fill('水墨留白');
      await editor.getByLabel('风格描述', { exact: true }).fill('宣纸纹理，淡墨晕染，大面积留白。');
      await editor.getByRole('button', { name: '保存风格预设', exact: true }).click();
      await expect(dialog.getByLabel('当前视频风格名称', { exact: true })).toHaveValue('水墨留白');
      await dialog.getByLabel('当前视频风格名称', { exact: true }).fill('淡彩水墨');
      await dialog.getByRole('button', { name: '另存为风格预设', exact: true }).click();
      editor = page.getByRole('dialog', { name: '新增风格预设', exact: true });
      await expect(editor.getByLabel('风格名称', { exact: true })).toHaveValue('淡彩水墨');
      await editor.getByRole('button', { name: '保存风格预设', exact: true }).click();
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频风格', exact: true }).click();
      await expect(page.getByRole('region', { name: '风格：淡彩水墨', exact: true })).toBeVisible();
      await page.getByRole('button', { name: sibling.title, exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await expect(dialog.getByLabel('选择风格', { exact: true })).toHaveValue('inherit');
      await dialog.getByLabel('选择风格', { exact: true }).selectOption({ label: '水墨留白' });
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByLabel('创意描述', { exact: true }).fill('后续修改创意');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () =>
          page.evaluate(async (id) => {
            const r = await window.studio.videos.get({ videoId: id });
            return r.ok ? r.value.video.visualStyle : null;
          }, sibling.id),
        )
        .toMatchObject({ mode: 'custom', name: '水墨留白' });
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      await dialog.getByLabel('选择风格', { exact: true }).selectOption('none');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByLabel('选择风格', { exact: true }).selectOption('inherit');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
