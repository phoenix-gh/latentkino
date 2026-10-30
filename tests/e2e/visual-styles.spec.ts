import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('nested style editor preserves its parent draft while closing and saving are disabled', async () =>
  withContinuousFixture(async (fixture) => {
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', {
        name: '视频设置',
        exact: true,
        includeHidden: true,
      });
      await selectOption(settings.getByLabel('选择风格', { exact: true }), 'custom');
      await settings.getByLabel('当前视频风格描述', { exact: true }).fill('父窗口中的风格草稿');
      await settings.getByRole('button', { name: '新增风格', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '新增风格预设', exact: true });
      await expect(editor.getByLabel('风格名称', { exact: true })).toBeFocused();
      // 子编辑器模态打开时父窗口从辅助树隐藏，草稿仍需保持挂载且不能关闭或保存。
      await expect(
        settings.getByRole('button', { name: '关闭视频设置', exact: true, includeHidden: true }),
      ).toBeDisabled();
      await expect(
        settings.getByRole('button', { name: '保存视频设置', exact: true, includeHidden: true }),
      ).toBeDisabled();
      await expect(settings.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '父窗口中的风格草稿',
      );
      await editor.getByLabel('风格名称', { exact: true }).fill('嵌套风格草稿');
      await page.keyboard.press('Escape');
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toBeVisible();
      await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect(editor.getByLabel('风格名称', { exact: true })).toHaveValue('嵌套风格草稿');
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(settings.getByRole('button', { name: '新增风格', exact: true })).toBeFocused();
      await expect(
        settings.getByRole('button', { name: '关闭视频设置', exact: true }),
      ).toBeEnabled();
      await expect(
        settings.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeEnabled();
      await expect(settings.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '父窗口中的风格草稿',
      );
    } finally {
      await application.close();
    }
  }));

test('manage reusable styles and apply an editable copy without changing other videos', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(180000);
    const sibling = f.projects.createVideo({
      projectId: f.project.id,
      title: '分镜测试',
      brief: '小猫散步',
    });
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
      await selectOption(dialog.getByLabel('选择风格', { exact: true }), { label: '温暖毛毡' });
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
      await card.getByRole('button', { name: '删除', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await expect(card).toHaveCount(0);
      await page.getByRole('button', { name: f.video.title, exact: true }).click();
      // 切换视频需要异步加载；等工作台出现后再重载，避免恢复成上一页的设置会话。
      await expect(page.getByRole('button', { name: '视频设置', exact: true })).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '毛毡纤维，暖色柔光，蓝色背景。',
      );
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
      await expect(dialog.getByLabel('选择风格', { exact: true })).toHaveAttribute(
        'data-value',
        'inherit',
      );
      await selectOption(dialog.getByLabel('选择风格', { exact: true }), { label: '水墨留白' });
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
      await selectOption(dialog.getByLabel('选择风格', { exact: true }), 'none');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await selectOption(dialog.getByLabel('选择风格', { exact: true }), 'inherit');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await app.close();
    }
  }));
