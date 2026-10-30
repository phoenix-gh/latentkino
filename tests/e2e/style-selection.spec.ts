import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions } from './helpers/select';
import { StylePresetService } from '../../src/features/styles/service';

test('applied style selects its preset without a duplicate and retains local changes after preset deletion', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const styles = new StylePresetService(fixture.db);
    const preset = styles.list().find((item) => item.name === '皮克斯风格')!;
    fixture.projects.saveGenerationSettings({
      videoId: fixture.video.id,
      expectedRevision: fixture.video.revision,
      visualStyle: {
        mode: 'custom',
        name: preset.name,
        prompt: preset.prompt,
        presetId: preset.id,
        presetRevision: preset.revision,
      },
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      const selector = dialog.getByLabel('选择风格', { exact: true });
      await expect(selector).toHaveAttribute('data-value', `preset:${preset.id}`);
      const options = await readSelectOptions(selector);
      expect(options.filter((option) => option.label.includes('皮克斯风格'))).toHaveLength(1);
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByLabel('当前视频风格名称', { exact: true }).fill('当前视频微调');
      await expect(selector).toHaveAttribute('data-value', 'custom');
      await dialog.getByLabel('当前视频风格名称', { exact: true }).fill(preset.name);
      await expect(selector).toHaveAttribute('data-value', `preset:${preset.id}`);
      await dialog.getByLabel('当前视频风格描述', { exact: true }).fill('临时修改');
      await expect(selector).toHaveAttribute('data-value', 'custom');
      await dialog.getByLabel('当前视频风格描述', { exact: true }).fill(preset.prompt);
      await expect(selector).toHaveAttribute('data-value', `preset:${preset.id}`);
      await dialog.getByLabel('当前视频风格描述', { exact: true }).fill('当前视频独有的柔光微调。');
      await expect(selector).toHaveAttribute('data-value', 'custom');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (stylePreset) => {
        const result = await window.studio.styles.remove({
          id: stylePreset.id,
          expectedRevision: stylePreset.revision,
        });
        if (!result.ok) throw Error(result.error.message);
      }, preset);
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      await expect(selector).toHaveAttribute('data-value', 'custom');
      await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '当前视频独有的柔光微调。',
      );
      await dialog.screenshot({ path: '.cache/video-style-selection.png' });
    } finally {
      await application.close();
    }
  }));
