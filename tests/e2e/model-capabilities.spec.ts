import { readSelectOptions, selectOption } from './helpers/select';
import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { launchDesktop } from './helpers/desktop';

test('model uses are multi-select and ordinary model selection only exposes text capability', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '能力测试',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'writer',
          name: '可兼用模型',
          model: 'multi',
          timeoutMs: 30000,
          temperature: 0.7,
          maxTokens: 3000,
        },
        {
          id: 'artist',
          name: '旧图像模型',
          model: 'artist',
          kind: 'image',
          timeoutMs: 600000,
          imageOptions: { sizes: ['1024x1024'] },
        },
      ],
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      const providerCard = page.getByRole('region', { name: 'LLM 提供商：能力测试', exact: true });
      await providerCard.getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑 LLM 提供商', exact: true });
      const model = editor.getByRole('region', { name: '模型：可兼用模型', exact: true });
      const artist = editor.getByRole('region', { name: '模型：旧图像模型', exact: true });
      await expect(model.getByRole('checkbox', { name: '文本模型', exact: true })).toBeChecked();
      await expect(artist.getByRole('checkbox', { name: '图像模型', exact: true })).toBeChecked();
      await expect(
        artist.getByRole('checkbox', { name: '文本模型', exact: true }),
      ).not.toBeChecked();
      await model.getByRole('checkbox', { name: '图像模型', exact: true }).check();
      await expect(model.getByRole('checkbox', { name: '文本模型', exact: true })).toBeChecked();
      await model.getByLabel('支持的图片尺寸', { exact: true }).fill('1024x1024, 1536x1024');
      await model.getByLabel('图片请求超时（秒）', { exact: true }).fill('900');
      await model.getByRole('checkbox', { name: '图像模型', exact: true }).uncheck();
      await model.getByRole('checkbox', { name: '图像模型', exact: true }).check();
      await expect(model.getByLabel('支持的图片尺寸', { exact: true })).toHaveValue(
        '1024x1024, 1536x1024',
      );
      await expect(model.getByLabel('图片请求超时（秒）', { exact: true })).toHaveValue('900');
      await model.locator('summary').click();
      await expect(model.getByLabel('温度（可选）', { exact: true })).toHaveValue('0.7');
      await expect(model.getByLabel('超时（秒）', { exact: true })).toHaveValue('30');
      await artist.getByRole('checkbox', { name: '文本模型', exact: true }).check();
      await expect(artist.getByLabel('图片请求超时（秒）', { exact: true })).toHaveValue('600');
      await artist.locator('summary').click();
      await expect(artist.getByLabel('超时（秒）', { exact: true })).toHaveValue('300');
      await artist.getByRole('checkbox', { name: '文本模型', exact: true }).uncheck();
      await expect(artist.getByLabel('图片请求超时（秒）', { exact: true })).toHaveValue('600');
      await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
      await expect(editor).toHaveCount(0);
      const pureImageRow = providerCard
        .locator('.settings-model')
        .filter({ hasText: '旧图像模型' });
      await expect(pureImageRow.getByRole('button')).toHaveCount(0);
      await expect(
        providerCard.getByRole('button', { name: '设为默认生图', exact: true }),
      ).toHaveCount(0);
      await providerCard
        .locator('.settings-model')
        .filter({ hasText: '可兼用模型' })
        .getByRole('button', { name: '设为默认', exact: true })
        .click();
      await expect(page.getByRole('region', { name: '工作站默认模型', exact: true })).toContainText(
        '可兼用模型',
      );
      await providerCard.getByRole('button', { name: '编辑', exact: true }).click();
      await expect(model.getByRole('checkbox', { name: '文本模型', exact: true })).toBeChecked();
      await expect(model.getByRole('checkbox', { name: '图像模型', exact: true })).toBeChecked();
      await page.screenshot({ path: 'docs/verification/screenshots/model-capabilities.png' });
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      await selectOption(page.getByLabel('图片生成方式', { exact: true }), 'openai');
      const images = page.getByLabel('图片模型', { exact: true });
      expect(await readSelectOptions(images)).toHaveLength(2);
      await selectOption(images, JSON.stringify([provider.id, 'writer']));
      await page.getByRole('button', { name: '保存图片生成默认', exact: true }).click();
      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      await page
        .getByRole('region', { name: '项目设置', exact: true })
        .getByRole('tab', { name: '生成方案', exact: true })
        .click();
      const textModels = page.getByLabel('项目默认 LLM', { exact: true });
      const textModelOptions = await readSelectOptions(textModels);
      expect(textModelOptions).toHaveLength(2);
      expect(
        textModelOptions.filter((option) => option.value === `${provider.id}/writer`),
      ).toHaveLength(1);
      const saved = await page.evaluate(() => window.studio.settings.list());
      expect(saved).toMatchObject({
        ok: true,
        value: {
          providers: [
            expect.objectContaining({
              models: expect.arrayContaining([
                expect.objectContaining({
                  id: 'writer',
                  capabilities: ['text', 'image'],
                  timeoutMs: 30000,
                  temperature: 0.7,
                  imageOptions: expect.objectContaining({ timeoutMs: 900000 }),
                }),
              ]),
            }),
          ],
        },
      });
      await page.evaluate(async () => {
        const result = await window.studio.settings.saveProvider({
          name: '仅文字提供商',
          baseUrl: 'http://127.0.0.1:1/v1',
          headers: [],
          enabled: true,
          models: [
            {
              id: 'text-only',
              name: '仅文字模型',
              model: 'text-only',
              capabilities: ['text'],
              timeoutMs: 3000,
            },
          ],
        });
        if (!result.ok) throw Error(result.error.message);
      });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      const imageCreation = page.getByRole('region', { name: '图片创作', exact: true });
      const inlineModel = imageCreation
        .locator('.image-description-composer')
        .getByLabel('图片模型', { exact: true });
      const imageOptions = await readSelectOptions(inlineModel);
      expect(imageOptions.filter((option) => option.value.startsWith('api:'))).toHaveLength(2);
      expect(imageOptions.some((option) => option.label.includes('仅文字模型'))).toBe(false);
      expect(imageOptions.some((option) => option.value === 'manual')).toBe(true);
      await expect(inlineModel).toHaveAttribute(
        'data-value',
        'api:' + JSON.stringify([provider.id, 'writer']),
      );
      await expect(
        imageCreation.getByRole('button', { name: '线上 API', exact: true }),
      ).toHaveCount(0);
    } finally {
      await application.close();
    }
  }));
