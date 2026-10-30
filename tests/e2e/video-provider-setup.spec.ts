import { expect, test } from '@playwright/test';
import { SettingsService } from '../../src/features/settings/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';

test('provider video setup preserves independent parameters and exposes video-only models in video defaults', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '视频能力配置',
      baseUrl: 'http://127.0.0.1:1/v1',
      enabled: true,
      headers: [],
      models: [
        {
          id: 'hybrid',
          name: '准备生成视频的模型',
          model: 'video-model',
          capabilities: ['text'],
          timeoutMs: 30000,
          temperature: 0.6,
        },
        {
          id: 'writer',
          name: '保留文本模型',
          model: 'writer',
          capabilities: ['text'],
          timeoutMs: 30000,
        },
      ],
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      const providerCard = page.getByRole('region', {
        name: 'LLM 提供商：视频能力配置',
        exact: true,
      });
      await providerCard.getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑 LLM 提供商', exact: true });
      const model = editor.getByRole('region', { name: '模型：准备生成视频的模型', exact: true });
      const textCapability = model.getByRole('checkbox', { name: '文本模型', exact: true });
      const videoCapability = model.getByRole('checkbox', { name: '视频模型', exact: true });
      await expect(textCapability).toBeChecked();
      await expect(videoCapability).not.toBeChecked();
      await videoCapability.check();
      await model.getByLabel('支持的视频尺寸', { exact: true }).fill('1920x1080, 1080x1920');
      await model.getByLabel('支持的视频时长（秒）', { exact: true }).fill('5, 10');
      await model.getByLabel('视频接口请求超时（秒）', { exact: true }).fill('240');
      await model.locator('summary').click();
      await expect(model.getByLabel('超时（秒）', { exact: true })).toHaveValue('30');
      await expect(model.getByLabel('温度（可选）', { exact: true })).toHaveValue('0.6');
      await textCapability.uncheck();
      await expect(videoCapability).toBeChecked();
      await expect(model.getByLabel('支持的视频尺寸', { exact: true })).toHaveValue(
        '1920x1080, 1080x1920',
      );
      await expect(model.getByLabel('支持的视频时长（秒）', { exact: true })).toHaveValue('5, 10');
      await expect(model.getByLabel('视频接口请求超时（秒）', { exact: true })).toHaveValue('240');
      await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
      await expect(editor).toHaveCount(0);
      const videoOnlyRow = providerCard
        .locator('.settings-model')
        .filter({ hasText: '准备生成视频的模型' });
      await expect(videoOnlyRow).toContainText('视频模型');
      await expect(videoOnlyRow.getByRole('button')).toHaveCount(0);
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      const defaults = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      const defaultTarget = defaults.getByLabel('默认视频生成方案', { exact: true });
      const videoOptions = await readSelectOptions(defaultTarget);
      expect(videoOptions.some((option) => option.label.includes('准备生成视频的模型'))).toBe(true);
      expect(videoOptions.some((option) => option.label.includes('保留文本模型'))).toBe(false);
      const targetKey = `openai:${provider.id}:hybrid`;
      await selectOption(defaultTarget, targetKey);
      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(defaultTarget).toHaveAttribute('data-value', targetKey);
      const savedSettings = await page.evaluate(() => window.studio.settings.list());
      expect(savedSettings).toMatchObject({
        ok: true,
        value: {
          providers: [
            expect.objectContaining({
              models: expect.arrayContaining([
                expect.objectContaining({
                  id: 'hybrid',
                  capabilities: ['video'],
                  timeoutMs: 30000,
                  temperature: 0.6,
                  videoOptions: {
                    protocol: 'openai-videos',
                    sizes: ['1920x1080', '1080x1920'],
                    durationOptions: [5, 10],
                    timeoutMs: 240000,
                  },
                }),
              ]),
            }),
          ],
          generationDefaults: {
            videoGeneration: {
              source: 'openai',
              modelRef: { providerId: provider.id, modelId: 'hybrid' },
            },
          },
        },
      });
      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      await page
        .getByRole('region', { name: '项目设置', exact: true })
        .getByRole('tab', { name: '生成方案', exact: true })
        .click();
      const textOptions = await readSelectOptions(page.getByLabel('项目默认 LLM', { exact: true }));
      expect(textOptions.some((option) => option.label.includes('准备生成视频的模型'))).toBe(false);
      expect(textOptions.some((option) => option.label.includes('保留文本模型'))).toBe(true);
    } finally {
      await application.close();
    }
  }));
