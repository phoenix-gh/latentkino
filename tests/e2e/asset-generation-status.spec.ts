import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { WorkflowService } from '../../src/features/workflows/service';

test('asset generation shows immediate and polled status even before workspace refresh includes the job', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    f.db.put('comfy_service', 'status-service', {
      name: 'Status mock',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const imageWorkflow = new WorkflowService(f.db).save({
      name: 'Status image workflow',
      serviceId: 'status-service',
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
    });
    f.projects.save({ ...f.project, imageWorkflowId: imageWorkflow.id });
    f.db.put('video', f.video.id, { ...f.video, productionMode: 'storyboard' }, f.video.revision);
    const asset = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'character',
      name: 'Status character',
      description: 'Girl',
      prompt: 'Portrait',
    });
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(
        ({ ipcMain }, { assetId, videoId, projectId }) => {
          const handlers = (ipcMain as any)._invokeHandlers,
            original = handlers.get('studio:request');
          let job: any;
          ipcMain.removeHandler('studio:request');
          ipcMain.handle('studio:request', (event, method, input) => {
            if (method === 'jobs.generateAsset') {
              job = {
                id: 'status-test-job',
                assetId,
                videoId,
                projectId,
                revision: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                status: 'queued',
                snapshot: { prompt: 'Portrait' },
                resultIds: [],
              };
              (globalThis as any).statusTestJob = job;
              return { ok: true, value: job };
            }
            if (method === 'jobs.get' && input.jobId === job?.id)
              return { ok: true, value: { job: (globalThis as any).statusTestJob, results: [] } };
            return original(event, method, input);
          });
        },
        { assetId: asset.id, videoId: f.video.id, projectId: f.project.id },
      );
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 Status character', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true });
      await editor.getByRole('button', { name: '生成', exact: true }).waitFor({ state: 'visible' });
      await editor.evaluate(async (element) => {
        await Promise.all(
          element
            .closest('.image-creation-editor')!
            .getAnimations()
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      const initialPreviewBounds = await editor.locator('.image-stage').boundingBox();
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect(
        editor.locator('.image-stage-status').getByText('排队中', { exact: true }),
      ).toBeVisible();
      const generatingButton = editor.getByRole('button', { name: '生成中…', exact: true });
      await expect(generatingButton).toBeDisabled();
      await expect(generatingButton).toHaveAttribute('aria-busy', 'true');
      await expect(editor.locator('.context-hint')).toHaveCount(0);
      expect((await editor.locator('.image-stage').boundingBox())!.y).toBeCloseTo(
        initialPreviewBounds!.y,
        0,
      );
      await expect(page.locator('.ea-card .ea-badge')).toHaveText('排队中');
      await app.evaluate(() => {
        const job = (globalThis as any).statusTestJob;
        job.status = 'running';
        job.revision++;
      });
      await expect(
        editor.locator('.image-stage-status').getByText('生成中', { exact: true }),
      ).toBeVisible();
      await expect(generatingButton).toBeVisible();
      await app.evaluate(() => {
        const job = (globalThis as any).statusTestJob;
        job.status = 'failed';
        job.error = '测试生成失败';
        job.revision++;
      });
      await expect(
        page.locator('[data-sonner-toast]').filter({ hasText: '失败 · 测试生成失败' }),
      ).toBeVisible();
      expect((await editor.locator('.image-stage').boundingBox())!.y).toBeCloseTo(
        initialPreviewBounds!.y,
        0,
      );
      await expect(editor.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
    } finally {
      await app.close();
    }
  }));
