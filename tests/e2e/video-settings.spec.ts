import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { launchDesktop } from './helpers/desktop';

test('video settings persist appearance without changing stored generation settings', async () =>
  withContinuousFixture(async (fixture) => {
    // 完整流程包含两种窗口尺寸、重新加载和多次浮层交互，隐藏测试窗口需要更长总预算。
    test.setTimeout(180000);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    for (const id of ['global', 'video']) {
      fixture.db.put('workflow', id, {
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
    }
    const legacyGenerationSettings = {
      videoWorkflowId: 'video',
      videoWorkflowIdsByMode: { T2VA: 'video' },
      videoGeneration: { source: 'workflow' as const, workflowId: 'video' },
      videoGenerationByMode: {
        Reference: { source: 'workflow' as const, workflowId: 'video' },
      },
    };
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, ...legacyGenerationSettings },
      fixture.video.revision,
    );
    settings.setGenerationDefaults({ videoWorkflowId: 'global' });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await expect(
        page.locator('.top-actions').getByRole('button', { name: '另存为创作方案', exact: true }),
      ).toHaveCount(0);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      for (const [width, height] of [
        [1280, 900],
        [640, 620],
      ]) {
        await page.setViewportSize({ width, height });
        await selectOption(dialog.getByLabel('选择风格', { exact: true }), 'custom');
        await dialog.getByLabel('当前视频风格描述', { exact: true }).fill('保留滚动中的风格草稿');
        await dialog.evaluate(async (element) => {
          await Promise.all(element.getAnimations().map((animation) => animation.finished));
        });
        const before = await dialog.locator('.vs-footer').boundingBox();
        await dialog.locator('.vs-scroll').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        const after = await dialog.locator('.vs-footer').boundingBox();
        expect(after!.y).toBeCloseTo(before!.y, 0);
        expect(after!.y + after!.height).toBeLessThanOrEqual(height);
        await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
          '保留滚动中的风格草稿',
        );
        await dialog.screenshot({ path: `.cache/video-settings-${width}.png` });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await dialog.getByRole('button', { name: '9:16', exact: true }).click();
      await dialog.getByLabel('当前视频风格名称', { exact: true }).fill('视频专属风格');
      await dialog.getByLabel('当前视频风格描述', { exact: true }).fill('柔光，低饱和度。');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      const savedVideo = await page.evaluate(async (videoId) => {
        const result = await window.studio.videos.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value.video;
      }, fixture.video.id);
      expect(savedVideo).toMatchObject({
        ...legacyGenerationSettings,
        spec: { aspectRatio: '9:16' },
        visualStyle: { mode: 'custom', name: '视频专属风格', prompt: '柔光，低饱和度。' },
      });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.reload();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await expect(dialog.getByRole('button', { name: '9:16', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(dialog.getByLabel('当前视频风格描述', { exact: true })).toHaveValue(
        '柔光，低饱和度。',
      );
      await expect(dialog.getByRole('tab')).toHaveCount(0);
      await expect(dialog.getByLabel('视频生成方案', { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: '另存为创作方案', exact: true })).toHaveCount(
        0,
      );
      await dialog.getByRole('button', { name: '取消', exact: true }).click();

      // 全局仍按生成方式配置方案，视频设置仅负责画幅和风格。
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '视频生成', exact: true }).click();
      const globalSettings = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      await selectOption(
        globalSettings.getByLabel('默认视频生成方案', { exact: true }),
        'workflow:global',
      );
      await selectOption(
        globalSettings.getByLabel('参考素材生成视频生成方案', { exact: true }),
        'workflow:video',
      );
      await globalSettings.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await expect(
        globalSettings.getByLabel('参考素材生成视频生成方案', { exact: true }),
      ).toHaveAttribute('data-value', 'workflow:video');
    } finally {
      await application.close();
    }
  }));

test('saving storyboard brief after appearance settings keeps its stored workflow', async () =>
  withContinuousFixture(async (fixture) => {
    // 隐藏窗口需完成设置保存和创意保存，预留完整流程的执行时间。
    test.setTimeout(60000);
    const video = fixture.projects.createVideo({
      projectId: fixture.project.id,
      title: 'Storyboard',
      brief: '原始创意',
    });
    fixture.db.put('workflow', 'own', {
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
    fixture.db.put('video', video.id, { ...video, videoWorkflowId: 'own' }, video.revision);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: 'Storyboard', exact: true }).click();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '视频设置', exact: true });
      await selectOption(settings.getByLabel('选择风格', { exact: true }), 'custom');
      await settings.getByLabel('当前视频风格描述', { exact: true }).fill('暖色柔光。');
      await settings.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        settings.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await settings.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByLabel('创意描述', { exact: true }).fill('后续编辑的创意');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const savedVideo = await page.evaluate(async (videoId) => {
            const response = await window.studio.videos.get({ videoId });
            if (!response.ok) throw Error(response.error.message);
            return response.value.video;
          }, video.id);
          return {
            brief: savedVideo.brief,
            workflow: savedVideo.videoWorkflowId,
            style: savedVideo.visualStyle,
          };
        })
        .toEqual({
          brief: '后续编辑的创意',
          workflow: 'own',
          style: { mode: 'custom', name: '自定义风格', prompt: '暖色柔光。' },
        });
    } finally {
      await application.close();
    }
  }));
