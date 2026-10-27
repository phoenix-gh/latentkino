import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';
import { SettingsService } from '../../src/features/settings/service';

test('image ratio options match the requested labels and submit the selected size', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    let receivedSize = '';
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      receivedSize = JSON.parse(body).size;
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Invalid server address');
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: `http://127.0.0.1:${address.port}`,
      headers: [],
      enabled: true,
      models: [
        { id: 'image', name: 'Image', model: 'gpt-image-2', kind: 'image', timeoutMs: 30000 },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '比例测试',
      design: '角色设定',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      const size = page.getByLabel('图片尺寸', { exact: true });
      await expect(size).toBeEnabled();
      const options = await readSelectOptions(size);
      expect(options.map((option) => option.label)).toEqual([
        '2:3 海报 · 1024 × 1536',
        '3:2 照片打印 · 1536 × 1024',
        '4:3 演示文稿 · 1344 × 1008',
        '1:1 正方形 · 1024 × 1024',
        '9:16 故事 · 864 × 1536',
        '16:9 宽屏 · 1536 × 864',
        '21:9 电影感 · 1680 × 720',
        '5:2 横幅 · 1600 × 640',
        '由模型决定',
      ]);
      await selectOption(size, '1600x640');
      await expect(size.locator('[data-slot=select-value]')).toHaveText('5:2');
      await page.getByRole('button', { name: '生成', exact: true }).click();
      await expect.poll(() => receivedSize, { timeout: 30000 }).toBe('1600x640');
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));

test('workflow image generation receives the selected cinema ratio', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const { WorkflowService } = await import('../../src/features/workflows/service');
    fixture.db.put('comfy_service', 'ratio-workflow-service', {
      name: 'Comfy',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const workflow = new WorkflowService(fixture.db).save({
      name: '图片工作流',
      serviceId: 'ratio-workflow-service',
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
    });
    fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '工作流比例',
      design: '角色设定',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      const size = page.getByLabel('图片尺寸', { exact: true });
      await expect(size).toBeEnabled();
      await selectOption(size, '1680x720');
      await expect(size.locator('[data-slot=select-value]')).toHaveText('21:9');
      await page.getByRole('button', { name: '生成', exact: true }).click();
      await expect
        .poll(
          () =>
            fixture.db
              .list<import('../../src/shared/domain').Job>('job')
              .find((job) => job.assetId === asset.id)?.snapshot.parameters,
          { timeout: 30000 },
        )
        .toMatchObject({ size: '1680x720', width: 1680, height: 720, aspectRatio: '21:9' });
    } finally {
      await app.close();
    }
  }));
