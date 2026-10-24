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
import { ContinuousService } from '../../src/features/continuous/service';
import { FrameService } from '../../src/features/media/frame-service';
test('next segments generate from the tail and adopt without opening a seam dialog', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '树林', description: '穿过树林', seconds: 1 },
      { title: '溪边', description: '抵达溪边', seconds: 1 },
      { title: '沿溪', description: '沿溪前行', seconds: 1 },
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
    const continuationService = new ContinuousService(
        f.db,
        f.projects,
        new FrameService(f.db, f.assets),
      ),
      result = f.projects.workspace(f.video.id).results[0];
    await continuationService.adoptCandidate({
      videoId: f.video.id,
      segmentId: first.id,
      resultId: result.id,
      expectedRevision: first.revision,
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      for (const index of [1, 2]) {
        await page.locator('[data-testid=segment-cards] .segment-select').nth(index).click();
        await expect(
          page.getByRole('button', { name: '编写本段提示词', exact: true }),
        ).toBeEnabled();
        await expect(page.getByText('默认尾帧续接', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
        await expect(page.getByLabel('最终提示词 · English')).toHaveValue(/Continue moving/);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByText('上一段第 24 帧 · 0.958 秒', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
        await page
          .getByRole('button', { name: '采用此版本', exact: true })
          .click({ timeout: 20000 });
        await expect
          .poll(async () => {
            const r = await page.evaluate(
              (id) => window.studio.videos.get({ videoId: id }),
              f.video.id,
            );
            return r.ok ? r.value.segments[index].continuityState : '';
          })
          .toBe('confirmed');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      const w = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(w.segments.every((s) => s.adoptedResultId && s.continuityState === 'confirmed')).toBe(
        true,
      );
      expect(w.segments.map((s) => s.adoptedSelection?.outUs)).toEqual([1000000, 1000000, 1000000]);
      expect(server.uploads).toBe(2);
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
