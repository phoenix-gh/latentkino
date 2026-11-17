import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';

test('episode image creator submits the assembled template with video style and preserves the last edit', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    let submitted = '';
    const server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/prompt') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        submitted = JSON.parse(raw).prompt['1'].inputs.text;
        res.end(JSON.stringify({ prompt_id: 'image-preview-job' }));
      } else if (req.url === '/queue')
        res.end(JSON.stringify({ queue_pending: [[1, 'image-preview-job']], queue_running: [] }));
      else res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const settings = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const service = settings.saveComfyService({
      name: 'Local images',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      enabled: true,
      headers: [],
    });
    const workflow = new WorkflowService(f.db).save({
      name: 'Images',
      serviceId: service.id,
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
      mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
      outputNodes: ['1'],
    });
    f.projects.save({ ...f.project, style: '项目水墨', imageWorkflowId: workflow.id });
    f.db.put(
      'video',
      f.video.id,
      {
        ...f.video,
        productionMode: 'storyboard',
        visualStyle: { mode: 'custom', name: '毛毡', prompt: '毛毡纤维，柔和照明' },
      },
      f.video.revision,
    );
    const asset = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'character',
      name: '小猫',
      description: '橘猫，蓝色背带裤',
      design: '橘色短毛猫，绿色眼睛，蓝色背带裤',
      prompt: '',
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 小猫', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true });
      const body = '橘色短毛猫，绿色眼睛，蓝色背带裤';
      await editor.getByLabel('画面描述', { exact: true }).fill(body);
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect.poll(() => submitted).toContain(body);
      expect(submitted).toContain('毛毡纤维，柔和照明');
      expect(submitted).not.toContain('项目水墨');
      expect(submitted.split(body)).toHaveLength(2);
      const saved = await page.evaluate(async (videoId) => {
        const result = await window.studio.videos.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, f.video.id);
      expect(saved.assets.find((item) => item.id === asset.id)?.prompt).toBe('');
      const job = saved.jobs.find((item) => item.assetId === asset.id);
      expect(job?.snapshot.prompt).toBe(submitted);
      expect(job?.snapshot.assetContent).toMatchObject({
        design: body,
        prompt: submitted,
      });
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText(body);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
