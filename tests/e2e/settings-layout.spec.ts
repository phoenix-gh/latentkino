import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('settings categories show a sidebar and the saved default model, including at narrow widths', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put('provider', 'primary', {
      name: '工作站模型服务',
      baseUrl: 'https://example.test/v1',
      apiType: 'chat-completions',
      apiKey: '',
      headers: [],
      enabled: true,
      models: [{ id: 'writer', name: '创意编写', model: 'writer-v1', timeoutMs: 30000 }],
    });
    fixture.db.put('preference', 'default-model', {
      value: { providerId: 'primary', modelId: 'writer' },
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      const navigation = page.getByRole('tablist', { name: '设置分类' });
      await expect(navigation).toHaveAttribute('aria-orientation', 'vertical');
      await expect(navigation.getByRole('tab')).toHaveCount(10);
      await expect(navigation.getByRole('tab').nth(1)).toHaveAccessibleName('图片生成');
      await expect(navigation.getByRole('tab').nth(2)).toHaveAccessibleName('视频生成');
      await expect(navigation.getByRole('tab', { name: '关于与更新', exact: true })).toBeVisible();
      const summary = page.getByRole('region', { name: '工作站默认模型', exact: true });
      await expect(summary).toContainText('创意编写');
      const navigationBounds = await navigation.boundingBox();
      const summaryBounds = await summary.boundingBox();
      expect(navigationBounds!.x + navigationBounds!.width).toBeLessThan(summaryBounds!.x);
      await page.getByRole('button', { name: '编辑', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '编辑 LLM 提供商' })).toBeVisible();
      await page.getByRole('button', { name: '取消', exact: true }).click();

      for (const width of [1100, 900]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(navigation.getByRole('tab', { name: '存储', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: '测试连接', exact: true })).toBeVisible();
        const overflow = await page.locator('.main-workspace').evaluate((element) => {
          return element.scrollWidth > element.clientWidth;
        });
        expect(overflow).toBe(false);
      }
    } finally {
      await application.close();
    }
  }));

test('settings navigation protects a draft and global-default feedback does not move the form', async () =>
  withContinuousFixture(async (fixture) => {
    // 隐藏的 Electron 测试窗口按约 1fps 绘制；多次点击的两帧稳定检查需要额外预算。
    test.setTimeout(60000);
    // 全局默认的“视频生成工作流”用于制造未保存修改，需要两个可选的视频工作流。
    for (const id of ['wf-a', 'wf-b'])
      fixture.db.put('workflow', id, {
        name: id,
        enabled: true,
        outputType: 'video',
        modes: ['T2VA'],
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
        mappings: [],
        outputNodes: [],
      });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      const defaults = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      const profile = defaults.getByLabel('默认视频生成方案', { exact: true });
      await selectOption(profile, 'workflow:wf-a');
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      await expect(page.getByRole('heading', { name: '视频生成', exact: true })).toBeVisible();
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-a');
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-a');
      await expect(page.getByRole('tab', { name: '视频生成', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await expect(page.getByRole('heading', { name: '图片生成', exact: true })).toBeVisible();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      await expect(profile).toHaveAttribute('data-value', '');
      await selectOption(profile, 'workflow:wf-a');
      const originalBounds = await defaults.boundingBox();
      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await expect(defaults.getByText('全局默认已保存。', { exact: true })).toHaveCount(0);
      expect((await defaults.boundingBox())!.height).toBe(originalBounds!.height);
      const currentSettings = await page.evaluate(() => window.studio.settings.list());
      expect(currentSettings).toMatchObject({
        ok: true,
        value: { generationDefaults: { videoWorkflowId: 'wf-a' } },
      });
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      await expect(page.getByRole('heading', { name: '图片生成', exact: true })).toBeVisible();
    } finally {
      await application.close();
    }
  }));
