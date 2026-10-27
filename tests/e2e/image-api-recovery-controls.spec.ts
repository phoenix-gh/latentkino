import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';

const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

test('shared image recovery downloads the paid result without reposting or saving an edited prompt', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    let generationRequests = 0;
    let downloadRequests = 0;
    let downloadReady = false;
    let serviceUrl = '';
    const server = createServer((request, response) => {
      request.resume();
      if (request.url === '/result.png') {
        downloadRequests++;
        response.statusCode = downloadReady ? 200 : 503;
        response.end(downloadReady ? imageBytes : 'temporary download failure');
        return;
      }
      if (request.method === 'POST' && request.url === '/v1/images/generations') {
        generationRequests++;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ url: serviceUrl + '/result.png' }] }));
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing local test server');
    serviceUrl = `http://127.0.0.1:${address.port}`;
    const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Recoverable Image API',
      baseUrl: serviceUrl + '/v1',
      enabled: true,
      headers: [],
      models: [
        { id: 'artist', name: 'Artist', model: 'image-model', kind: 'image', timeoutMs: 3000 },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'artist' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '待恢复场景',
      design: 'Original paid image prompt',
      prompt: 'Original paid image prompt',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 待恢复场景', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑', exact: true });
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect(editor.getByRole('button', { name: '重新下载图片', exact: true })).toBeEnabled({
        timeout: 20000,
      });
      expect(generationRequests).toBe(1);
      expect(downloadRequests).toBe(1);
      await page.evaluate(async (providerId) => {
        const settings = await window.studio.settings.list();
        if (!settings.ok) throw Error(settings.error.message);
        const provider = settings.value.providers.find((item) => item.id === providerId);
        if (!provider) throw Error('Missing image provider');
        const result = await window.studio.settings.saveProvider({ ...provider, enabled: false });
        if (!result.ok) throw Error(result.error.message);
      }, provider.id);
      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 待恢复场景', exact: true }).click();
      await expect(editor.getByRole('button', { name: '重新下载图片', exact: true })).toBeEnabled();
      await editor
        .getByLabel('画面描述', { exact: true })
        .fill('Unsaved prompt must survive recovery');
      // 编辑器内容稳定后比较任务恢复前后的位置，确认状态变化不会挤动布局。
      await page
        .getByRole('region', { name: '图片创作', exact: true })
        .evaluate(async (element) => {
          await Promise.all(
            element.getAnimations().map((animation) => animation.finished.catch(() => {})),
          );
        });
      const initialBounds = await editor.locator('.image-stage').boundingBox();
      downloadReady = true;
      await editor.getByRole('button', { name: '重新下载图片', exact: true }).click();
      await expect(editor.locator('.image-stage img')).toBeVisible({
        timeout: 20000,
      });
      expect(generationRequests).toBe(1);
      expect(downloadRequests).toBe(2);
      expect((await editor.locator('.image-stage').boundingBox())!.y).toBeCloseTo(
        initialBounds!.y,
        0,
      );
      expect(await editor.locator('.context-hint').count()).toBe(0);
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText(
        'Unsaved prompt must survive recovery',
      );
      const savedAsset = await page.evaluate(
        async ({ projectId, assetId }) => {
          const result = await window.studio.assets.list({ projectId });
          if (!result.ok) throw Error(result.error.message);
          return result.value.assets.find((item) => item.id === assetId);
        },
        { projectId: fixture.project.id, assetId: asset.id },
      );
      expect(savedAsset?.prompt).toBe('Original paid image prompt');
      expect(savedAsset?.adoptedVersionId).toBeUndefined();
    } finally {
      await application.close();
      server.closeAllConnections();
      await new Promise<void>((complete) => server.close(() => complete()));
    }
  }));
