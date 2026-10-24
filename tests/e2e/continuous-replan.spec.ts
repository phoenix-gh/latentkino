import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { resolve } from 'node:path';
test('replan is available in the planned segment section and retains existing results', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '树林', description: '穿过树林', seconds: 1 },
      { title: '溪边', description: '抵达溪边', seconds: 1 },
    ]);
    const clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      first = f.projects.workspace(f.video.id).segments[0];
    await seedResult(f, first.id, clip);
    const server = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      settings = new SettingsService(f.db, resolve(f.root, 'media'), {
        get: () => '',
        set: () => {},
      });
    settings.saveProvider({
      name: 'mock',
      baseUrl: server.url + '/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
    });
    const service = settings.saveComfyService({
        name: 'mock',
        baseUrl: server.url,
        headers: [],
        enabled: true,
      }),
      wf = new WorkflowService(f.db).save({
        name: '连续生成',
        serviceId: service.id,
        outputType: 'video',
        modes: ['T2VA', 'I2VA'],
        promptProfileId: 'h3',
        template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '', mode: '', image: '' } } },
        mappings: [
          { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
          { source: 'generationMode', nodeId: '1', input: 'mode', required: true },
          { source: 'firstFrame', nodeId: '1', input: 'image', required: true },
        ],
        outputNodes: ['1'],
        maxSeconds: 10,
        maxReferences: 1,
      });
    f.projects.save({ ...f.project, videoWorkflowId: wf.id });
    const current = f.projects.workspace(f.video.id).video;
    f.db.put(
      'video',
      current.id,
      {
        ...current,
        continuous: {
          ...current.continuous!,
          motionIntent: '沿森林小路前进，到达溪边',
          planSource: '沿森林小路前进，到达溪边',
        },
      },
      current.revision,
    );
    const original = f.projects.workspace(f.video.id).segments.map((s) => s.id),
      app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        step = page
          .locator('details.creative-step')
          .filter({ has: page.getByRole('heading', { name: '段落规划', exact: true }) });
      await step.getByRole('button', { name: '重新规划', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '重新规划段落', exact: true });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      expect(server.requests).toHaveLength(0);
      await step.getByRole('button', { name: '重新规划', exact: true }).click();
      await dialog.getByRole('button', { name: '确认重新规划', exact: true }).click();
      await expect(step.locator('.creative-segment')).toHaveCount(3);
      const updated = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(updated.segments.every((s) => !original.includes(s.id))).toBe(true);
      expect(updated.results).toHaveLength(1);
      expect(updated.results[0].segmentId).toBe(original[0]);
      await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
      await expect(page.locator('.segment-card')).toHaveCount(3);
      await expect(
        page.getByRole('heading', { name: '第 01 段 · 穿过树林', exact: true }),
      ).toBeVisible();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
      await server.close();
    }
  }));
