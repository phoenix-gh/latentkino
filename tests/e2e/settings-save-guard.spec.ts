import { selectOption } from './helpers/select';
import { expect, test, type Page } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { WorkflowService } from '../../src/features/workflows/service';

async function cancelConfirmation(page: Page, confirmations: string[]) {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  confirmations.push(await dialog.innerText());
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  // 同次操作不得排队出现第二次确认。
  await expect(dialog).toHaveCount(0);
}

test('settings save clears the guard and each pointer or keyboard navigation asks only once', async () =>
  withContinuousFixture(async (fixture) => {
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
      const confirmations: string[] = [];

      await page.getByRole('button', { name: '设置', exact: true }).click();
      const navigation = page.getByRole('tablist', { name: '设置分类', exact: true });
      const workflows = navigation.getByRole('tab', { name: '视频生成', exact: true });
      const storage = navigation.getByRole('tab', { name: '提示词模板', exact: true });
      const images = navigation.getByRole('tab', { name: '提示词模板', exact: true });
      await workflows.click();
      const defaults = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      const profile = defaults.getByLabel('默认视频生成方案', { exact: true });
      const header = page.locator('.header-right');
      await selectOption(profile, 'workflow:wf-a');
      await expect(header.getByText('有未保存修改', { exact: true })).toBeVisible();

      await storage.click();
      await cancelConfirmation(page, confirmations);
      await expect(workflows).toHaveAttribute('aria-selected', 'true');
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-a');
      await expect(header.getByText('有未保存修改', { exact: true })).toBeVisible();
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]).toContain('未保存');

      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await expect(header.getByText('已保存', { exact: true })).toBeVisible();
      expect(confirmations).toHaveLength(1);
      await storage.click();
      await expect(page.getByRole('heading', { name: '提示词模板', exact: true })).toBeVisible();
      expect(confirmations).toHaveLength(1);
      const saved = await page.evaluate(() => window.studio.settings.list());
      expect(saved).toMatchObject({
        ok: true,
        value: { generationDefaults: { videoWorkflowId: 'wf-a' } },
      });

      await workflows.click();
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-a');
      await selectOption(profile, 'workflow:wf-b');
      await expect(header.getByText('有未保存修改', { exact: true })).toBeVisible();
      await workflows.focus();
      await page.keyboard.press('ArrowDown');
      await expect(images).toBeFocused();
      await expect(workflows).toHaveAttribute('aria-selected', 'true');
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-b');
      expect(confirmations).toHaveLength(1);

      await page.keyboard.press('Enter');
      await cancelConfirmation(page, confirmations);
      await expect(workflows).toHaveAttribute('aria-selected', 'true');
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-b');
      await expect(header.getByText('有未保存修改', { exact: true })).toBeVisible();
      expect(confirmations).toHaveLength(2);
      await page.keyboard.press('Escape');
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-b');
      expect(confirmations).toHaveLength(2);

      await images.focus();
      await page.keyboard.press('Space');
      await cancelConfirmation(page, confirmations);
      await expect(workflows).toHaveAttribute('aria-selected', 'true');
      await expect(profile).toHaveAttribute('data-value', 'workflow:wf-b');
      expect(confirmations).toHaveLength(3);
      const unchanged = await page.evaluate(() => window.studio.settings.list());
      expect(unchanged).toMatchObject({
        ok: true,
        value: { generationDefaults: { videoWorkflowId: 'wf-a' } },
      });
    } finally {
      await application.close();
    }
  }));

test('saving an image workflow after a canceled category switch clears dirty without another confirmation', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put('comfy_service', 'image-guard-service', {
      name: '隔离生图服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const workflow = new WorkflowService(fixture.db).save({
      name: '隔离图片工作流',
      serviceId: 'image-guard-service',
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const confirmations: string[] = [];
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      const imageSettings = page.getByRole('region', { name: '工作站图片生成设置', exact: true });
      await selectOption(imageSettings.getByLabel('图片生成方式', { exact: true }), 'workflow');
      await selectOption(imageSettings.getByLabel('图片工作流', { exact: true }), workflow.id);
      const header = page.locator('.header-right');
      await expect(header.getByText('有未保存修改', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: '存储', exact: true }).click();
      await cancelConfirmation(page, confirmations);
      await expect(imageSettings).toBeVisible();
      expect(confirmations).toHaveLength(1);
      await imageSettings.getByRole('button', { name: '保存图片生成默认', exact: true }).click();
      await expect(page.getByText('图片生成默认已保存。', { exact: true })).toBeVisible();
      await expect(header.getByText('已保存', { exact: true })).toBeVisible();
      expect(confirmations).toHaveLength(1);
      const saved = await page.evaluate(() => window.studio.settings.list());
      expect(saved).toMatchObject({
        ok: true,
        value: { imageGenerationDefaults: { source: 'workflow', workflowId: workflow.id } },
      });
      await page.getByRole('tab', { name: '存储', exact: true }).click();
      await expect(page.getByRole('heading', { name: '媒体存储', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      await expect(page.getByRole('heading', { name: '媒体存储', exact: true })).toHaveCount(0);
      expect(confirmations).toHaveLength(1);
    } finally {
      await application.close();
    }
  }));
