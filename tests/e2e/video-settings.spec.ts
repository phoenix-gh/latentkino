import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { launchDesktop } from './helpers/desktop';
test('video settings persist independent overrides, inherit project/global values, and keep save-as inside settings', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    for (const id of ['global', 'project', 'video'])
      f.db.put('workflow', id, {
        name: id + ' workflow',
        mappings: [],
        outputNodes: [],
        enabled: true,
        serviceId: 'svc',
        outputType: 'video',
        modes: ['T2VA', 'I2VA'],
        promptProfileId: 'h3',
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 1,
      });
    settings.setGenerationDefaults({ videoWorkflowId: 'global', promptProfileId: 'h3' });
    new PromptPresetService(f.db).initializeVideo(f.video.id);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await expect(
        page.locator('.top-actions').getByRole('button', { name: '另存为提示词模板', exact: true }),
      ).toHaveCount(0);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '基础设置', exact: true }).click();
      for (const [width, height] of [
        [1280, 900],
        [640, 620],
      ]) {
        await page.setViewportSize({ width, height });
        await dialog.getByLabel('选择风格', { exact: true }).selectOption('custom');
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
        await dialog.getByLabel('选择风格', { exact: true }).selectOption('inherit');
        await dialog.screenshot({ path: `.cache/video-settings-${width}.png` });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await dialog.screenshot({ path: '.cache/video-settings-generation.png' });
      await expect(dialog.getByText(/生效工作流：global workflow/)).toBeVisible();
      await expect(dialog.getByLabel('视频生成工作流', { exact: true })).toHaveValue('');
      await dialog.getByLabel('视频生成工作流', { exact: true }).selectOption('video');
      await dialog.getByLabel('提示词规范', { exact: true }).selectOption('generic-video');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByLabel('视频生成工作流', { exact: true })).toHaveValue('video');
      await expect(dialog.getByLabel('提示词规范', { exact: true })).toHaveValue('generic-video');
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (projectId) => {
        const api = window.studio,
          p = await api.projects.list();
        if (!p.ok) throw Error(p.error.message);
        const project = p.value.find((p) => p.id === projectId)!;
        const saved = await api.projects.save({
          ...project,
          videoWorkflowId: 'project',
          promptProfileId: 'h3',
        });
        if (!saved.ok) throw Error(saved.error.message);
      }, f.project.id);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByText(/生效工作流：video workflow/)).toBeVisible();
      await dialog.getByLabel('视频生成工作流', { exact: true }).selectOption('');
      await dialog.getByLabel('提示词规范', { exact: true }).selectOption('');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(dialog.getByText(/生效工作流：project workflow/)).toBeVisible();
      await expect(dialog.getByText(/生效提示词规范：MiniMax H3/)).toBeVisible();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.evaluate(async (projectId) => {
        const api = window.studio,
          p = await api.projects.list();
        if (!p.ok) throw Error(p.error.message);
        const project = p.value.find((p) => p.id === projectId)!;
        const r = await api.projects.save({
          ...project,
          videoWorkflowId: undefined,
          promptProfileId: undefined,
        });
        if (!r.ok) throw Error(r.error.message);
      }, f.project.id);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      const global = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      await global.getByLabel('视频生成工作流', { exact: true }).selectOption('global');
      await global.getByLabel('提示词规范', { exact: true }).selectOption('generic-video');
      await global.getByRole('button', { name: '保存全局默认', exact: true }).click();
      await expect(global.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: f.video.title, exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(dialog.getByText(/生效工作流：global workflow/)).toBeVisible();
      await expect(dialog.getByText(/生效提示词规范：通用视频/)).toBeVisible();
      await dialog.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '另存为提示词模板', exact: true }),
      ).toBeEnabled();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));

test('saving storyboard brief after video settings keeps its workflow overrides', async () =>
  withContinuousFixture(async (f) => {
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
      promptProfileId: 'h3',
      minSeconds: 1,
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
    });
    new PromptPresetService(f.db).initializeVideo(video.id);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '视频设置', exact: true });
      await settings.getByRole('tab', { name: '生成设置', exact: true }).click();
      await settings.getByLabel('视频生成工作流', { exact: true }).selectOption('own');
      await settings.getByLabel('提示词规范', { exact: true }).selectOption('generic-video');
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
            profile: result.promptProfileId,
          };
        })
        .toEqual({ brief: '后续编辑的创意', workflow: 'own', profile: 'generic-video' });
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
