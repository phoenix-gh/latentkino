import { selectOption } from './helpers/select';
import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import type { GenerationResult, MediaFile } from '../../src/shared/domain';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

const PNG_IMAGE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

type ImageRequest = {
  model: string;
  prompt: string;
  size: string;
  n: number;
};

async function readProject(page: Page, projectId: string) {
  return page.evaluate(async (id) => {
    const response = await window.studio.projects.list();
    if (!response.ok) throw Error(response.error.message);
    const project = response.value.find((candidate) => candidate.id === id);
    if (!project) throw Error('Project not found');
    return project;
  }, projectId);
}

async function readLibrary(page: Page, projectId: string) {
  return page.evaluate(async (id) => {
    const response = await window.studio.assets.list({ projectId: id });
    if (!response.ok) throw Error(response.error.message);
    return response.value;
  }, projectId);
}

test('global API image defaults preserve legacy workflows, allow project overrides and generate ordinary asset versions', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const screenshotDirectory =
      process.env.MK_STUDIO_SCREENSHOT_DIR ?? resolve('.cache/unified-image-generation');
    await mkdir(screenshotDirectory, { recursive: true });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '统一生图街道',
      design: '黄昏时分，雨水映照着安静街道上的灯光',
      prompt: '黄昏时分，雨水映照着安静街道上的灯光',
    });
    const requests: ImageRequest[] = [];
    const unexpectedPaths: string[] = [];
    const server = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/images/generations') {
        unexpectedPaths.push(request.url ?? '');
        request.resume();
        response.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body) as ImageRequest);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ b64_json: PNG_IMAGE }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Invalid mock server address');
    const serverUrl = `http://127.0.0.1:${address.port}`;
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1440, height: 960 });
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const configuration = await page.evaluate(
        async ({ baseUrl, projectId }) => {
          const provider = await window.studio.settings.saveProvider({
            name: '隔离图片 API',
            baseUrl: baseUrl + '/v1',
            apiKey: 'isolated-image-key',
            headers: [],
            enabled: true,
            models: [
              {
                id: 'image-engine',
                name: '隔离图片模型',
                model: 'custom-paint-engine',
                kind: 'image',
                timeoutMs: 30000,
                imageOptions: { sizes: ['1024x1024', '1536x864', '864x1536'] },
              },
            ],
          });
          if (!provider.ok) throw Error(provider.error.message);
          const service = await window.studio.settings.saveComfyService({
            name: '隔离 ComfyUI',
            baseUrl: baseUrl + '/comfy',
            headers: [],
            enabled: true,
          });
          if (!service.ok) throw Error(service.error.message);
          const workflow = await window.studio.workflows.save({
            name: '旧项目图片工作流',
            serviceId: service.value.id,
            outputType: 'image',
            template: { '1': { class_type: 'SaveImage', inputs: {} } },
            mappings: [],
            outputNodes: ['1'],
          });
          if (!workflow.ok) throw Error(workflow.error.message);
          const projects = await window.studio.projects.list();
          if (!projects.ok) throw Error(projects.error.message);
          const project = projects.value.find((candidate) => candidate.id === projectId);
          if (!project) throw Error('Project not found');
          // 旧项目只有 imageWorkflowId，验证全局 API 默认不会静默覆盖旧选择。
          const saved = await window.studio.projects.save({
            ...project,
            imageWorkflowId: workflow.value.id,
          });
          if (!saved.ok) throw Error(saved.error.message);
          return { providerId: provider.value.id, workflowId: workflow.value.id };
        },
        { baseUrl: serverUrl, projectId: fixture.project.id },
      );
      await page.reload();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      const globalSettings = page.getByRole('region', { name: '工作站图片生成设置' });
      await selectOption(globalSettings.getByLabel('图片生成方式', { exact: true }), 'openai');
      await expect(globalSettings.getByLabel('图片模型', { exact: true })).toHaveAttribute(
        'data-value',
        JSON.stringify([configuration.providerId, 'image-engine']),
      );
      await expect(globalSettings.getByLabel('图片尺寸', { exact: true })).toHaveAttribute(
        'data-value',
        '',
      );
      await globalSettings.getByRole('button', { name: '保存图片生成默认', exact: true }).click();
      await expect(page.getByText('图片生成默认已保存。', { exact: true })).toBeVisible();
      const globalTarget = {
        source: 'openai',
        modelRef: { providerId: configuration.providerId, modelId: 'image-engine' },
      };
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const response = await window.studio.settings.list();
            if (!response.ok) throw Error(response.error.message);
            return response.value.imageGenerationDefaults;
          }),
        )
        .toEqual(globalTarget);

      await page.screenshot({
        path: join(screenshotDirectory, 'image-generation-settings-1440.png'),
      });
      await page.setViewportSize({ width: 900, height: 960 });
      await expect(
        globalSettings.getByRole('button', { name: '保存图片生成默认', exact: true }),
      ).toBeVisible();
      expect(
        await page
          .locator('.main-workspace')
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await page.screenshot({
        path: join(screenshotDirectory, 'image-generation-settings-900.png'),
      });
      await page.setViewportSize({ width: 1440, height: 960 });

      await page.getByRole('tab', { name: 'LLM 提供商', exact: true }).click();
      const providerCard = page.getByRole('region', {
        name: 'LLM 提供商：隔离图片 API',
        exact: true,
      });
      await expect(providerCard.getByText('图像模型', { exact: true })).toBeVisible();
      await expect(providerCard.getByRole('button', { name: '测试连接', exact: true })).toHaveCount(
        0,
      );
      await providerCard.getByRole('button', { name: '编辑', exact: true }).click();
      const providerEditor = page.getByRole('dialog', { name: '编辑 LLM 提供商', exact: true });
      await expect(
        providerEditor.getByRole('checkbox', { name: '图像模型', exact: true }),
      ).toBeChecked();
      await expect(
        providerEditor.getByRole('checkbox', { name: '文本模型', exact: true }),
      ).not.toBeChecked();
      await expect(providerEditor.getByLabel('支持的图片尺寸', { exact: true })).toHaveValue(
        '1024x1024, 1536x864, 864x1536',
      );
      await expect(
        providerEditor.getByLabel('图片请求超时（秒）', { exact: true }),
      ).toHaveAttribute('max', '1200');
      await expect(providerEditor.getByLabel('温度（可选）', { exact: true })).toHaveCount(0);
      await expect(
        providerEditor.getByLabel('最大输出 token（可选）', { exact: true }),
      ).toHaveCount(0);
      await providerEditor.getByLabel('支持参考图', { exact: true }).check();
      await providerEditor.getByLabel('最多参考图', { exact: true }).click();
      await providerEditor.getByLabel('最多参考图', { exact: true }).fill('3');
      await page.screenshot({
        path: join(screenshotDirectory, 'image-model-capabilities-1440.png'),
      });
      await providerEditor.getByRole('button', { name: '保存提供商', exact: true }).click();
      await expect(providerEditor).not.toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(async (providerId) => {
            const response = await window.studio.settings.list();
            if (!response.ok) throw Error(response.error.message);
            return response.value.providers.find((provider) => provider.id === providerId)
              ?.models[0].imageOptions;
          }, configuration.providerId),
        )
        .toMatchObject({ supportsReferences: true, maxReferences: 3 });
      expect(requests).toHaveLength(0);

      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      await page
        .getByRole('region', { name: '项目设置', exact: true })
        .getByRole('tab', { name: '生成方案', exact: true })
        .click();
      const projectSource = page.getByLabel('图片生成方式', { exact: true });
      await expect(projectSource).toHaveAttribute('data-value', 'workflow');
      await expect(page.getByLabel('图片工作流', { exact: true })).toHaveAttribute(
        'data-value',
        configuration.workflowId,
      );
      await selectOption(projectSource, '');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const project = await readProject(page, fixture.project.id);
          return !project.imageGeneration && !project.imageWorkflowId;
        })
        .toBe(true);

      await selectOption(projectSource, 'workflow');
      await selectOption(page.getByLabel('图片工作流', { exact: true }), configuration.workflowId);
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => (await readProject(page, fixture.project.id)).imageGeneration)
        .toEqual({
          source: 'workflow',
          workflowId: configuration.workflowId,
        });
      await selectOption(projectSource, '');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const project = await readProject(page, fixture.project.id);
          return !project.imageGeneration && !project.imageWorkflowId;
        })
        .toBe(true);

      // 重载后再从普通素材入口提交，覆盖持久化、继承解析与真实 API Job 链路。
      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 统一生图街道', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect.poll(() => requests.length).toBe(1);
      await expect
        .poll(
          async () => {
            const library = await readLibrary(page, fixture.project.id);
            return library.jobs.find((job) => job.assetId === asset.id)?.status;
          },
          { timeout: 20000 },
        )
        .toBe('succeeded');
      const library = await readLibrary(page, fixture.project.id);
      const job = library.jobs.find((candidate) => candidate.assetId === asset.id);
      expect(job).toMatchObject({
        status: 'succeeded',
        snapshot: {
          imageApi: {
            providerId: configuration.providerId,
            model: 'custom-paint-engine',
            size: '1536x864',
          },
          videoSpec: { width: 160, height: 90 },
        },
      });
      expect(job?.snapshot.workflow).toBeUndefined();
      expect(job?.snapshot.serviceId).toBeUndefined();
      expect(requests).toEqual([
        {
          model: 'custom-paint-engine',
          prompt: job!.snapshot.prompt,
          size: '1536x864',
          n: 1,
        },
      ]);
      expect(requests[0].prompt).toContain(asset.prompt);
      const versions = library.versions.filter((version) => version.assetId === asset.id);
      expect(versions).toHaveLength(1);
      expect(versions[0].sourceJobId).toBe(job!.id);
      const results = fixture.db.list<GenerationResult>('result', job!.id);
      expect(results).toHaveLength(1);
      expect(results[0].fileId).toBe(versions[0].fileId);
      const file = fixture.db.require<MediaFile>('file', versions[0].fileId);
      expect(existsSync(join(file.root, file.relativePath))).toBe(true);
      expect((await readProject(page, fixture.project.id)).defaultSpec).toEqual(
        fixture.project.defaultSpec,
      );
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      const imageCreation = page.getByRole('region', { name: '图片创作', exact: true });
      await expect(
        imageCreation.getByRole('button', { name: '线上 API', exact: true }),
      ).toHaveCount(0);
      await expect(imageCreation.getByLabel('图片模型', { exact: true })).toHaveAttribute(
        'data-value',
        'api:' + JSON.stringify([configuration.providerId, 'image-engine']),
      );
      await expect(imageCreation.getByLabel('图片尺寸', { exact: true })).toHaveAttribute(
        'data-value',
        '1536x864',
      );
      await imageCreation.getByLabel('素材名称', { exact: true }).fill('API 窗口候选');
      await imageCreation
        .getByLabel('画面描述', { exact: true })
        .fill('候选图在点击存入素材后才创建版本');
      await imageCreation.getByRole('button', { name: '生成', exact: true }).click();
      const saveCandidate = imageCreation.getByRole('button', { name: '存入素材', exact: true });
      await expect(saveCandidate).toBeEnabled({ timeout: 20000 });
      expect((await readLibrary(page, fixture.project.id)).versions).toHaveLength(1);
      expect(requests).toHaveLength(2);
      expect(requests[1]).toMatchObject({ model: 'custom-paint-engine', size: '1536x864' });
      await saveCandidate.click();
      await expect(
        imageCreation.getByRole('button', { name: '已存入素材', exact: true }),
      ).toBeDisabled();
      expect((await readLibrary(page, fixture.project.id)).versions).toHaveLength(2);
      expect(unexpectedPaths).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await application.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
