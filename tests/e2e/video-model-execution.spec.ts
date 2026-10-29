import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { closeDesktop, launchDesktop } from './helpers/desktop';

test('continuous generation uses the configured provider video model without ComfyUI controls', async () => {
  await withContinuousFixture(async (fixture) => {
    fixture.db.put('provider', 'video-provider', {
      name: '视频提供商',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'video-model',
          name: '测试视频模型',
          model: 'video-model',
          capabilities: ['video'],
          timeoutMs: 1000,
          videoOptions: {
            durationOptions: [4, 8],
            sizes: ['1280x720'],
            modes: ['T2VA', 'I2VA'],
            timeoutMs: 1000,
          },
        },
      ],
    });
    fixture.db.put('preference', 'generation-defaults', {
      value: {
        videoGeneration: {
          source: 'openai',
          modelRef: { providerId: 'video-provider', modelId: 'video-model' },
        },
      },
    });
    fixture.db.put(
      'video',
      fixture.video.id,
      {
        ...fixture.video,
        continuous: { firstMode: 'T2VA', motionIntent: '', planSource: fixture.video.brief },
      },
      fixture.video.revision,
    );
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const savedSegment = fixture.projects.saveSegment({
      ...segment,
      continuousPlanned: true,
      generationMode: 'T2VA',
      plannedSeconds: 4,
      prompts: { zh: '镜头向前', en: 'Move forward', submitLanguage: 'en', syncState: 'synced' },
    });
    // 计划标记由规划服务维护，普通段落编辑不会写入这个服务端字段。
    fixture.db.put(
      'segment',
      savedSegment.id,
      { ...savedSegment, continuousPlanned: true },
      savedSegment.revision,
    );
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
      await expect(page.getByLabel('本次执行位置', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '生成当前段落', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '视频设置', exact: true });
      await settings.getByRole('tab', { name: '生成设置', exact: true }).click();
      await expect(settings.getByText('生效方案：测试视频模型', { exact: true })).toBeVisible();
      await expect(settings.getByText('模型提供商', { exact: true })).toBeVisible();
      await settings.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
      await expect
        .poll(async () => {
          const result = await page.evaluate(
            (videoId) => window.studio.videos.get({ videoId }),
            fixture.video.id,
          );
          return result.ok ? result.value.jobs.map((job) => job.snapshot.videoApi?.modelId) : [];
        })
        .toEqual(['video-model']);
    } finally {
      await closeDesktop(app);
    }
  });
});
