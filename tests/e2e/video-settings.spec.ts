import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { launchDesktop } from './helpers/desktop';
test('video settings persist independent overrides, inherit project/global values, and offer no scheme save-as', async () =>
  withContinuousFixture(async (f) => {
    // 完整流程包含两种窗口尺寸、重新加载和多次浮层交互，隐藏测试窗口需要更长总预算。
    test.setTimeout(180000);
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    for (const id of ['global', 'project', 'video'])
      f.db.put('workflow', id, {
        name: id + ' workflow',
        mappings: [],
        outputNodes: [],
        enabled: true,
        serviceId: 'svc',
        outputType: 'video',
        modes: id === 'video' ? ['T2VA', 'I2VA', 'Reference'] : ['T2VA', 'I2VA'],
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 1,
      });
    settings.setGenerationDefaults({ videoWorkflowId: 'global' });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await expect(
        page.locator('.top-actions').getByRole('button', { name: '另存为创作方案', exact: true }),
      ).toHaveCount(0);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '基础设置', exact: true }).click();
      for (const [width, height] of [
        [1280, 900],
        [640, 620],
      ]) {
        await page.setViewportSize({ width, height });
        await selectOption(dialog.getByLabel('选择风格', { exact: true }), 'custom');
        await dialog
          .getByLabel('当前视频风格描述', { exact: true })
          .fill('保留分区切换中的风格草稿');
        await dialog.evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((a) => a.finished));
        });
        const before = await dialog.locator('.vs-footer').boundingBox();
        await dialog.locator('.vs-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
        const after = await dialog.locator('.vs-footer').boundingBox();
        expect(after!.y).toBeCloseTo(before!.y, 0);
        expect(after!.y + after!.height).toBeLessThanOrEqual(height);
        await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
        await dialog.getByRole('tab', { name: '基础设置', exact: true }).click();
        await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
          '保留分区切换中的风格草稿',
        );
        await selectOption(dialog.getByLabel('选择风格', { exact: true }), 'inherit');
        await dialog.screenshot({ path: `.cache/video-settings-${width}.png` });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await dialog.screenshot({ path: '.cache/video-settings-generation.png' });
      await expect(dialog.getByText(/生效方案：global workflow/)).toBeVisible();
      await expect(dialog.getByLabel('视频生成方案', { exact: true })).toHaveAttribute(
        'data-value',
        '',
      );
      await selectOption(dialog.getByLabel('视频生成方案', { exact: true }), 'workflow:video');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByLabel('视频生成方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:video',
      );
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (projectId) => {
        const api = window.studio,
          p = await api.projects.list();
        if (!p.ok) throw Error(p.error.message);
        const project = p.value.find((p) => p.id === projectId)!;
        const saved = await api.projects.save({
          ...project,
          videoWorkflowId: 'project',
        });
        if (!saved.ok) throw Error(saved.error.message);
      }, f.project.id);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByText(/生效方案：video workflow/)).toBeVisible();
      await selectOption(dialog.getByLabel('视频生成方案', { exact: true }), '');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(dialog.getByText(/生效方案：project workflow/)).toBeVisible();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (projectId) => {
        const api = window.studio,
          p = await api.projects.list();
        if (!p.ok) throw Error(p.error.message);
        const project = p.value.find((p) => p.id === projectId)!;
        const r = await api.projects.save({
          ...project,
          videoWorkflowId: undefined,
        });
        if (!r.ok) throw Error(r.error.message);
      }, f.project.id);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      const global = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      await selectOption(global.getByLabel('默认视频生成方案', { exact: true }), 'workflow:global');
      await selectOption(
        global.getByLabel('参考素材生成视频生成方案', { exact: true }),
        'workflow:video',
      );
      await global.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await expect(global.getByLabel('参考素材生成视频生成方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:video',
      );
      await page.getByRole('button', { name: f.video.title, exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByText(/生效方案：global workflow/)).toBeVisible();
      // 模板只有内置默认与自定义（ADR-0003），不再提供另存为创作方案。
      await dialog.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await expect(dialog.getByRole('button', { name: '另存为创作方案', exact: true })).toHaveCount(
        0,
      );
    } finally {
      await app.close();
    }
  }));

test('saving storyboard brief after video settings keeps its workflow overrides', async () =>
  withContinuousFixture(async (f) => {
    // 隐藏窗口需完成两次浮层选择、设置保存和创意保存，预留完整流程的执行时间。
    test.setTimeout(60000);
    const video = f.projects.createVideo({
      projectId: f.project.id,
      title: 'Storyboard',
      brief: '原始创意',
    });
    f.db.put('workflow', 'own', {
      name: '视频专属工作流',
      enabled: true,
      outputType: 'video',
      serviceId: 'svc',
      modes: ['T2VA'],
      minSeconds: 1,
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '视频设置', exact: true });
      await settings.getByRole('tab', { name: '生成设置', exact: true }).click();
      await selectOption(settings.getByLabel('视频生成方案', { exact: true }), 'workflow:own');
      await settings.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await settings.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByLabel('创意描述', { exact: true }).fill('后续编辑的创意');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const result = await page.evaluate(async (id) => {
            const response = await window.studio.videos.get({ videoId: id });
            if (!response.ok) throw Error(response.error.message);
            return response.value.video;
          }, video.id);
          return {
            brief: result.brief,
            workflow: result.videoWorkflowId,
          };
        })
        .toEqual({ brief: '后续编辑的创意', workflow: 'own' });
    } finally {
      await app.close();
    }
  }));
