/**
 * 设置 → 视频生成 → H3 提示词：提示词语言默认双语，切换后立即保存，重新打开仍是所选语言；
 * 关闭 LLM 编写后不能选择语言（固定转换只出中文）。
 */
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('H3 提示词语言默认双语，切换到中文后保存并在重新加载后保持', async () =>
  withContinuousFixture(async (fixture) => {
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 960 });
      const openVideoSettings = async () => {
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await page
          .getByRole('tablist', { name: '设置分类' })
          .getByRole('tab', { name: '视频生成', exact: true })
          .click();
        return page.getByRole('radiogroup', { name: 'H3 提示词语言', exact: true });
      };
      let languages = await openVideoSettings();
      const chinese = () => languages.getByRole('radio', { name: '中文', exact: true });
      await expect(languages.getByRole('radio', { name: '双语', exact: true })).toBeChecked();
      // 单选项跟随已保存的设置，保存完成后才显示为选中。
      await chinese().click();
      await expect(chinese()).toBeChecked();
      await expect(page.getByText('H3 提示词改为中文编写。')).toBeVisible();
      await expect(page.getByText('只写中文并提交中文', { exact: false })).toBeVisible();
      const stored = await page.evaluate(async () => {
        const result = await window.studio.settings.list();
        if (!result.ok) throw Error(result.error.message);
        return result.value.promptLanguage;
      });
      expect(stored).toBe('zh');
      await page
        .locator('.settings-h3-prompt')
        .screenshot({ path: 'docs/verification/screenshots/prompt-language.png' });

      // 关闭 LLM 编写后语言不可选，保留原来的选择。
      await page.getByRole('checkbox', { name: '使用 LLM 编写 H3 提示词', exact: true }).click();
      await expect(chinese()).toBeDisabled();
      await expect(page.getByText('使用 LLM 编写时才能选择语言。')).toBeVisible();
      await page.getByRole('checkbox', { name: '使用 LLM 编写 H3 提示词', exact: true }).click();

      await page.reload();
      languages = await openVideoSettings();
      await expect(chinese()).toBeChecked();
      await expect(chinese()).toBeEnabled();
    } finally {
      await application.close();
    }
  }));
