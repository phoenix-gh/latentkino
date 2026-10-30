import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { closeDesktop, launchDesktop } from './helpers/desktop';

test('storyboard generation uses the configured global setting for its generation mode', async () => {
  await withContinuousFixture(async (fixture) => {
    const video = fixture.projects.createVideo({
      projectId: fixture.project.id,
      title: '分镜继承测试',
    });
    const segment = fixture.projects.workspace(video.id).segments[0];
    fixture.db.put('comfy_service', 'inheritance-service', {
      name: '继承测试服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    fixture.db.put('workflow', 'workflow-b', {
      name: 'workflow-b',
      serviceId: 'inheritance-service',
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
    fixture.db.put('preference', 'generation-defaults', {
      value: {
        videoGenerationByMode: {
          T2VA: { source: 'workflow', workflowId: 'workflow-b' },
        },
      },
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
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.getByRole('button', { name: video.title, exact: true }).click();
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      await page.getByRole('button', { name: '生成本段', exact: true }).click();
      await expect
        .poll(async () => {
          const result = await page.evaluate(
            (videoId) => window.studio.videos.get({ videoId }),
            video.id,
          );
          if (!result.ok) throw Error(result.error.message);
          return result.value.jobs.map((job) => ({
            segmentId: job.segmentId,
            workflowId: job.snapshot.workflow?.id,
          }));
        })
        .toEqual([{ segmentId: segment.id, workflowId: 'workflow-b' }]);
    } finally {
      await closeDesktop(application);
    }
  });
});
