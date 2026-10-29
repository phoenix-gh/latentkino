import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('video defaults use a compact complete list and persist provider models alongside workflows', async () =>
  withContinuousFixture(async (fixture) => {
    const workflow = {
      name: 'MiniMax H3 Faster',
      enabled: true,
      outputType: 'video',
      modes: ['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'],
      minSeconds: 1,
      maxSeconds: 12,
      durationOptions: [],
      maxReferences: 5,
      mappings: [],
      outputNodes: [],
    };
    fixture.db.put('workflow', 'all-modes', workflow);
    fixture.db.put('workflow', 'frames-only', {
      ...workflow,
      name: '首尾帧过渡',
      modes: ['FL2VA'],
    });
    fixture.db.put('provider', 'video-provider', {
      name: '我的模型服务',
      baseUrl: 'http://127.0.0.1:1/v1',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'video-model',
          name: 'API 视频模型',
          model: 'video-v1',
          capabilities: ['video'],
          timeoutMs: 30000,
          videoOptions: { modes: ['T2VA', 'I2VA'] },
        },
        { id: 'writer', name: '文本模型', model: 'writer', timeoutMs: 30000 },
      ],
    });
    fixture.db.put('preference', 'generation-defaults', {
      value: { videoWorkflowId: 'all-modes' },
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      const defaults = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      const defaultPicker = defaults.getByLabel('默认视频生成方案', { exact: true });
      await expect(defaultPicker).toBeVisible({ timeout: 5000 });
      await expect(defaultPicker).toHaveAttribute('data-value', 'workflow:all-modes');
      await expect(defaults.locator('.video-defaults-mode-row')).toHaveCount(5);
      await expect(defaults.getByRole('heading', { name: '全局视频默认设置' })).toHaveCount(0);
      const before = await defaults.boundingBox();
      expect(before!.height).toBeLessThan(550);

      const firstFrame = defaults.getByLabel('首帧图生视频生成方案', { exact: true });
      await firstFrame.click();
      const popup = page.getByRole('listbox');
      await expect(popup.getByText('LLM 提供商 · 视频模型', { exact: true })).toBeVisible();
      await expect(popup.getByText('ComfyUI · 工作流', { exact: true })).toBeVisible();
      await expect(popup.getByRole('option', { name: /文本模型/ })).toHaveCount(0);
      await expect(popup.locator('[data-value="workflow:frames-only"]')).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      await popup.locator('[data-value="openai:video-provider:video-model"]').click();
      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      expect((await defaults.boundingBox())!.height).toBe(before!.height);
      const saved = await page.evaluate(() => window.studio.settings.list());
      expect(saved).toMatchObject({
        ok: true,
        value: {
          generationDefaults: {
            videoGenerationByMode: {
              I2VA: {
                source: 'openai',
                modelRef: { providerId: 'video-provider', modelId: 'video-model' },
              },
            },
          },
        },
      });
      await page.reload();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      await expect(firstFrame).toContainText('API 视频模型');
      await expect(firstFrame).toContainText('API');
      const tail = defaults.getByLabel('尾帧生成视频生成方案', { exact: true });
      await tail.click();
      await expect(
        page.getByRole('listbox').locator('[data-value="openai:video-provider:video-model"]'),
      ).toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Escape');
      await expect(tail).toBeFocused();
      if (process.env.MK_STUDIO_QA_SCREENSHOT) {
        await page
          .locator('.settings-content')
          .screenshot({ path: process.env.MK_STUDIO_QA_SCREENSHOT });
      }
      await page.setViewportSize({ width: 900, height: 800 });
      expect(
        await page
          .locator('.main-workspace')
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await selectOption(firstFrame, '');
      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(firstFrame).toContainText('跟随默认');
    } finally {
      await application.close();
    }
  }));
