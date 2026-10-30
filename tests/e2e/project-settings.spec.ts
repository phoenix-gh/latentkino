import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption, readSelectOptions } from './helpers/select';

test('project settings keep one draft across compact sidebar categories and protect navigation', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: '项目设置', exact: true }).first().click();
      const settings = page.getByRole('region', { name: '项目设置', exact: true });
      await expect(settings.getByRole('tab')).toHaveCount(3);
      await expect(settings.getByRole('tablist')).toHaveAttribute('aria-orientation', 'vertical');
      await settings.getByLabel('项目名称', { exact: true }).fill('重新规划的项目');
      await settings.getByLabel('项目描述', { exact: true }).fill('跨分类保留的项目描述');
      await settings.getByRole('tab', { name: '画面与风格', exact: true }).click();
      await settings.getByLabel('默认视觉风格', { exact: true }).fill('自然光，暖色调，细腻材质。');
      await settings.getByText('默认帧率', { exact: true }).click();
      await expect(settings.getByLabel('默认帧率', { exact: true })).toBeFocused();
      await settings.getByLabel('默认帧率', { exact: true }).fill('30');
      await settings.getByRole('button', { name: '9:16', exact: true }).click();
      await settings.getByRole('tab', { name: '生成方案', exact: true }).click();
      await settings.getByRole('tab', { name: '基本信息', exact: true }).click();
      await expect(settings.getByLabel('项目名称', { exact: true })).toHaveValue('重新规划的项目');
      await page.getByRole('button', { name: '设置', exact: true }).click();
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toContainText('项目设置有未保存修改');
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await expect(settings.getByLabel('项目描述', { exact: true })).toHaveValue(
        '跨分类保留的项目描述',
      );
      await settings.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(settings.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
      const savedProjects = await page.evaluate(() => window.studio.projects.list());
      expect(savedProjects).toMatchObject({
        ok: true,
        value: [
          expect.objectContaining({
            name: '重新规划的项目',
            description: '跨分类保留的项目描述',
            style: '自然光，暖色调，细腻材质。',
            defaultSpec: expect.objectContaining({ aspectRatio: '9:16', fps: 30 }),
          }),
        ],
      });
      await settings.getByRole('tab', { name: '画面与风格', exact: true }).click();
      await settings.getByRole('checkbox', { name: '锁定整个项目的画幅比例', exact: true }).check();
      await settings.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(confirmation).toContainText('统一为 9:16');
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await expect(
        settings.getByRole('checkbox', { name: '锁定整个项目的画幅比例', exact: true }),
      ).toBeChecked();
      const beforeLock = await page.evaluate(() => window.studio.projects.list());
      expect(beforeLock).toMatchObject({
        ok: true,
        value: [expect.objectContaining({ ratioLocked: false })],
      });
      await settings.getByRole('button', { name: '保存修改', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(settings.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
      const lockedVideo = await page.evaluate(
        (videoId) => window.studio.videos.get({ videoId }),
        fixture.video.id,
      );
      expect(lockedVideo).toMatchObject({
        ok: true,
        value: { video: { spec: { aspectRatio: '9:16', fps: fixture.video.spec.fps } } },
      });
      await settings.screenshot({ path: '.cache/project-settings-appearance.png' });
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.locator('html')).toHaveClass(/dark/);
      await page.setViewportSize({ width: 960, height: 650 });
      await expect
        .poll(() =>
          settings.evaluate((element) => element.getBoundingClientRect().right <= innerWidth),
        )
        .toBe(true);
      const footerBounds = await settings.locator('.ps-footer').boundingBox();
      expect(footerBounds!.y + footerBounds!.height).toBeLessThanOrEqual(650);
      await settings.screenshot({ path: '.cache/project-settings-narrow-dark.png' });
      await settings.getByLabel('默认视觉风格', { exact: true }).fill('确认放弃的风格草稿');
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(settings).toHaveCount(0);
      await page.getByRole('button', { name: '项目设置', exact: true }).first().click();
      await settings.getByRole('tab', { name: '画面与风格', exact: true }).click();
      await expect(settings.getByLabel('默认视觉风格', { exact: true })).toHaveValue(
        '自然光，暖色调，细腻材质。',
      );
    } finally {
      await application.close();
    }
  }));

test('project generation defaults keep provider video choices and clear inherited legacy image bindings', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    fixture.db.put('workflow', 'project-image', {
      name: '项目图片工作流',
      enabled: true,
      outputType: 'image',
      mappings: [],
      outputNodes: [],
    });
    fixture.db.put('provider', 'project-provider', {
      name: '项目提供商',
      enabled: true,
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      headers: [],
      models: [
        {
          id: 'writer',
          name: '项目文字模型',
          model: 'writer',
          capabilities: ['text'],
          timeoutMs: 1000,
        },
        {
          id: 'video',
          name: '项目视频模型',
          model: 'video',
          capabilities: ['video'],
          timeoutMs: 1000,
          videoOptions: { modes: ['T2VA'], durationOptions: [4] },
        },
      ],
    });
    fixture.db.put('project', fixture.project.id, {
      ...fixture.project,
      imageWorkflowId: 'project-image',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '项目设置', exact: true }).first().click();
      const settings = page.getByRole('region', { name: '项目设置', exact: true });
      await settings.getByRole('tab', { name: '生成方案', exact: true }).click();
      await expect(settings.getByLabel('图片工作流', { exact: true })).toHaveAttribute(
        'data-value',
        'project-image',
      );
      await selectOption(settings.getByLabel('图片生成方式', { exact: true }), '');
      const textChoices = await readSelectOptions(
        settings.getByLabel('项目默认 LLM', { exact: true }),
      );
      expect(textChoices.some((choice) => choice.label.includes('项目视频模型'))).toBe(false);
      await selectOption(
        settings.getByLabel('项目默认 LLM', { exact: true }),
        'project-provider/writer',
      );
      await selectOption(
        settings.getByLabel('视频生成方案', { exact: true }),
        'openai:project-provider:video',
      );
      await settings.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(settings.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
      const saved = await page.evaluate(() => window.studio.projects.list());
      if (!saved.ok) throw Error(saved.error.message);
      expect(saved.value[0].imageGeneration).toBeUndefined();
      expect(saved.value[0].imageWorkflowId).toBeUndefined();
      expect(saved.value[0].defaultModelRef).toEqual({
        providerId: 'project-provider',
        modelId: 'writer',
      });
      expect(saved.value[0].videoGeneration).toEqual({
        source: 'openai',
        modelRef: { providerId: 'project-provider', modelId: 'video' },
      });
      await settings.screenshot({ path: '.cache/project-settings-generation.png' });
    } finally {
      await application.close();
    }
  }));
