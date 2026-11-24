import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('界面跟随系统语言，切换保留工具草稿，重新打开沿用选择', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root, 'zh-TW');
    try {
      const page = await app.firstWindow();
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      await page.getByRole('tab', { name: '工具箱', exact: true }).click();
      await page.getByRole('button', { name: '图片生成', exact: true }).click();
      const prompt = page.getByRole('textbox', { name: '图片提示词', exact: true });
      await prompt.fill('场景中的道具叫“设置”。');
      await page.getByRole('button', { name: '界面语言', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'English', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(
        page.getByRole('heading', { name: 'Image generation', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Image prompt', exact: true })).toHaveValue(
        '场景中的道具叫“设置”。',
      );
      await expect(page.getByRole('region', { name: 'Image generation history' })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Interface language' })).toBeVisible();
      await page.getByRole('button', { name: 'Open settings' }).click();
      await expect(page.getByRole('tab', { name: 'LLM providers' })).toBeVisible();
      await page.getByRole('button', { name: 'Interface language' }).click();
      await page.getByRole('menuitemradio', { name: 'Use system setting', exact: true }).click();
      await expect(page.getByRole('tab', { name: 'LLM 提供商' })).toBeVisible();
    } finally {
      await app.close();
    }
  }));

test('不支持的系统语言回退英文，项目名称保持原文', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.projects.create({ name: '中文项目 · 设置' });
    const app = await launchDesktop(fixture.root, 'fr-CA');
    try {
      const page = await app.firstWindow();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.getByRole('tab', { name: 'Project', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'MK Video Studio', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'My projects', exact: true })).toBeVisible();
      await expect(page.getByText('中文项目 · 设置', { exact: true }).last()).toBeVisible();
    } finally {
      await app.close();
    }
  }));
