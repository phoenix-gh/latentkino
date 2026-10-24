import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';

test('episode asset preview matches the submitted prompt while the editable body stays separate', async () =>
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
      prompt: '橘色短毛猫，绿色眼睛，蓝色背带裤',
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 小猫', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '素材编辑', exact: true });
      const details = editor.getByRole('tab', { name: '素材设定', exact: true });
      if (await details.isVisible()) await details.click();
      const body = '橘色短毛猫，绿色眼睛，蓝色背带裤，胸前黄色纽扣';
      await editor.getByLabel('图片提示词', { exact: true }).fill(body);
      await editor.getByRole('button', { name: '预览最终提示词', exact: true }).click();
      const preview = page.getByRole('dialog', { name: '最终图片提示词', exact: true });
      const final = await preview.locator('pre').innerText();
      expect(final).toMatch(/^风格：毛毡纤维，柔和照明\n\n目的：制作角色参考图/);
      expect(final).not.toContain('项目水墨');
      expect(final.endsWith('图片提示词：' + body)).toBe(true);
      await page.screenshot({ path: '.cache/asset-final-prompt-preview.png' });
      await page.getByRole('button', { name: '关闭最终图片提示词', exact: true }).click();
      await editor.getByRole('button', { name: '生成图片', exact: true }).click();
      await expect.poll(() => submitted).toBe(final);
      const saved = await page.evaluate(async (videoId) => {
        const result = await window.studio.videos.get({ videoId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, f.video.id);
      expect(saved.assets.find((a) => a.id === asset.id)?.prompt).toBe(body);
      expect(saved.jobs.find((j) => j.assetId === asset.id)?.snapshot.prompt).toBe(final);
      const images = editor.getByRole('tab', { name: '参考图片', exact: true });
      if (await images.isVisible()) await images.click();
      await editor.getByRole('button', { name: '上次提交提示词', exact: true }).click();
      await expect(
        page.getByRole('dialog', { name: '上次提交提示词', exact: true }).locator('pre'),
      ).toHaveText(final);
      await page.getByRole('button', { name: '关闭上次提交提示词', exact: true }).click();
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
