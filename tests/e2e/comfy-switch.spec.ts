import { test, expect } from '@playwright/test';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { resolve } from 'node:path';
test('switching ComfyUI sends new tasks to the selected server and persists the choice', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    const clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      a = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      b = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    const first = settings.saveComfyService({
        name: '本机 A',
        baseUrl: a.url,
        headers: [],
        enabled: true,
      }),
      second = settings.saveComfyService({
        name: '远程 B',
        baseUrl: b.url,
        headers: [],
        enabled: true,
      });
    const workflow = new WorkflowService(f.db).save({
      name: '测试工作流',
      serviceId: first.id,
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '' } } },
      mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt', required: true }],
      outputNodes: ['1'],
      maxSeconds: 10,
      maxReferences: 0,
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '模型与工作流', exact: true }).click();
      await page.getByRole('tab', { name: 'ComfyUI 服务', exact: true }).click();
      const firstCard = page.getByRole('region', { name: 'ComfyUI 服务：本机 A', exact: true }),
        secondCard = page.getByRole('region', { name: 'ComfyUI 服务：远程 B', exact: true });
      await expect(page.getByLabel('当前生成服务')).toHaveCount(0);
      await secondCard.getByRole('button', { name: '设为默认', exact: true }).click();
      await expect(secondCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const submit = () =>
        page.evaluate(
          async (input) => {
            const r = await window.studio.jobs.trial(input);
            if (!r.ok) throw Error(r.error.message);
            return r.value;
          },
          { projectId: f.project.id, workflowId: workflow.id, parameters: { prompt: 'forward' } },
        );
      const jobB = await submit();
      expect(jobB.snapshot.serviceId).toBe(second.id);
      await firstCard.getByRole('button', { name: '设为默认', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(secondCard.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
      await expect.poll(() => b.submissions.length).toBe(1);
      expect(a.submissions).toHaveLength(0);
      const jobA = await submit();
      expect(jobA.snapshot.serviceId).toBe(first.id);
      await expect.poll(() => a.submissions.length).toBe(1);
      await page.reload();
      await page.getByRole('button', { name: '模型与工作流', exact: true }).click();
      await page.getByRole('tab', { name: 'ComfyUI 服务', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await firstCard.getByRole('button', { name: '默认', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '默认', exact: true })).toHaveCount(0);
    } finally {
      await app.close();
      await a.close();
      await b.close();
    }
  }));
