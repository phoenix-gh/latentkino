import { selectOption } from './helpers/select';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { SettingsService } from '../../src/features/settings/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('image safety rejection is visible in task details without changing the prompt or retrying', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    let generationRequests = 0;
    const server = createServer((request, response) => {
      request.resume();
      generationRequests++;
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: {
            message: 'Your request was rejected by the safety system. safety_violations=[sexual].',
            type: 'invalid_request_error',
          },
        }),
      );
    });
    await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试图片服务未监听端口');
    const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '安全审核测试服务',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      headers: [],
      enabled: true,
      models: [
        {
          id: 'image-model',
          name: '审核测试模型',
          model: 'gpt-image-2',
          capabilities: ['image'],
          timeoutMs: 5000,
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image-model' },
    });
    const originalPrompt = '儿童动画中的拟人兔角色，穿着完整服装，白色背景。';
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '审核说明测试角色',
      design: originalPrompt,
      prompt: originalPrompt,
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 审核说明测试角色', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑', exact: true });
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect
        .poll(async () => {
          const response = await page.evaluate(() => window.studio.jobs.list({ scope: 'all' }));
          return response.ok ? response.value.items[0]?.status : undefined;
        })
        .toBe('failed');
      expect(generationRequests).toBe(1);
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await page.getByRole('button', { name: '任务', exact: true }).click();
      await selectOption(page.getByLabel('任务范围', { exact: true }), 'all');
      const task = page.getByRole('region', { name: '任务：审核说明测试角色', exact: true });
      await task.getByText('任务详情', { exact: true }).click();
      await expect(task.getByText(/安全审核.*拒绝/)).toBeVisible();
      await expect(task.getByText(/HTTP 400/)).toBeVisible();
      const storedPrompt = await page.evaluate(
        async ({ projectId, assetId }) => {
          const response = await window.studio.assets.list({ projectId });
          return response.ok
            ? response.value.assets.find((item) => item.id === assetId)?.prompt
            : undefined;
        },
        { projectId: fixture.project.id, assetId: asset.id },
      );
      expect(storedPrompt).toBe(originalPrompt);
      expect(generationRequests).toBe(1);
    } finally {
      await application.close();
      server.closeAllConnections();
      await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
    }
  }));
