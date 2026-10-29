import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { closeDesktop, launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('storyboard settings follow a changed video default while preserving an explicit execution override', async () => {
  await withContinuousFixture(async (fixture) => {
    const video = fixture.projects.createVideo({
      projectId: fixture.project.id,
      title: '分镜继承测试',
    });
    const segment = fixture.projects.workspace(video.id).segments[0];
    for (const id of ['workflow-a', 'workflow-b', 'workflow-c']) {
      fixture.db.put('workflow', id, {
        name: id,
        enabled: true,
        outputType: 'video',
        modes: ['T2VA'],
        maxSeconds: 10,
        minSeconds: 1,
        maxReferences: 0,
        durationOptions: [],
        mappings: [],
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        outputNodes: ['1'],
      });
    }
    fixture.db.put('preference', 'generation-defaults', {
      value: { videoWorkflowId: 'workflow-a' },
    });
    fixture.db.put(
      'video',
      video.id,
      {
        ...video,
        stageStates: {
          script: 'confirmed',
          assets: 'confirmed',
          storyboard: 'confirmed',
          plan: 'pending_confirmation',
        },
      },
      video.revision,
    );
    fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        generationMode: 'T2VA',
        plannedSeconds: 5,
        description: '镜头向前移动',
        prompts: { zh: '向前移动', en: 'Move forward', submitLanguage: 'en', syncState: 'synced' },
      },
      segment.revision,
    );
    fixture.db.put(
      'stage',
      'plan',
      { videoId: video.id, stage: 'plan', content: [], status: 'pending_confirmation' },
      0,
      video.id,
    );
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.getByRole('button', { name: video.title, exact: true }).click();
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '视频设置', exact: true });

      async function openSettings() {
        await page.getByRole('button', { name: '视频设置', exact: true }).click();
        await dialog.getByRole('tab', { name: '生成设置', exact: true }).click();
      }

      async function saveAndClose() {
        await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
        await expect(
          dialog.getByRole('button', { name: '保存视频设置', exact: true }),
        ).toBeDisabled();
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
      }

      await openSettings();
      await expect(dialog.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:workflow-a',
      );
      await selectOption(dialog.getByLabel('视频生成方案', { exact: true }), 'workflow:workflow-b');
      await expect(dialog.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:workflow-b',
      );
      await saveAndClose();

      await openSettings();
      await expect(dialog.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:workflow-b',
      );
      await selectOption(
        dialog.getByLabel('当前分镜视频方案', { exact: true }),
        'workflow:workflow-a',
      );
      await saveAndClose();

      await openSettings();
      await selectOption(dialog.getByLabel('视频生成方案', { exact: true }), 'workflow:workflow-c');
      await saveAndClose();
      await openSettings();
      await expect(dialog.getByLabel('视频生成方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:workflow-c',
      );
      await expect(dialog.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:workflow-a',
      );
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await closeDesktop(app);
    }
  });
});
