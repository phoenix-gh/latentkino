import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';

test('reference images wrap without being clipped when the description is long', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '多参考图角色',
      design: '原始描述',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const composer = page.locator('.image-description-composer');
      await composer.getByLabel('画面描述', { exact: true }).fill('长文本描述\n'.repeat(150));
      const imagePath = resolve('tests/fixtures/visuals/forest.png');
      await queueOpenDialog(app, { paths: Array.from({ length: 6 }, () => imagePath) });
      await composer.getByRole('button', { name: '上传参考图' }).click();
      const items = composer.locator('.image-reference-item');
      await expect(items).toHaveCount(6);
      const layout = await composer.evaluate((element) => {
        const list = element.querySelector('.image-reference-list')!;
        const items = Array.from(list.querySelectorAll('.image-reference-item'));
        const listBounds = list.getBoundingClientRect();
        const toolbarBounds = element
          .querySelector('.image-description-toolbar')!
          .getBoundingClientRect();
        const editorBounds = element
          .querySelector('.reference-description-editor')!
          .getBoundingClientRect();
        const imageBounds = items[0].querySelector('img')!.getBoundingClientRect();
        const labelBounds = items[0].querySelector('span')!.getBoundingClientRect();
        const itemBounds = items[0].getBoundingClientRect();
        return {
          rows: new Set(items.map((item) => item.getBoundingClientRect().top)).size,
          clipped: items.some((item) => item.getBoundingClientRect().bottom > listBounds.bottom),
          scrolls: list.scrollWidth > list.clientWidth || list.scrollHeight > list.clientHeight,
          overlap: editorBounds.bottom > listBounds.top || listBounds.bottom > toolbarBounds.top,
          toolbarClipped: toolbarBounds.bottom > element.getBoundingClientRect().bottom,
          labelOnImage:
            labelBounds.left >= imageBounds.left &&
            labelBounds.top >= imageBounds.top &&
            labelBounds.right <= imageBounds.right &&
            labelBounds.bottom <= imageBounds.bottom,
          itemHeight: itemBounds.height,
          imageHeight: imageBounds.height,
        };
      });
      expect(layout.rows).toBe(2);
      expect(layout.clipped).toBe(false);
      expect(layout.scrolls).toBe(false);
      expect(layout.overlap).toBe(false);
      expect(layout.toolbarClipped).toBe(false);
      expect(layout.labelOnImage).toBe(true);
      expect(layout.itemHeight).toBeCloseTo(layout.imageHeight, 0);
      const description = composer.getByLabel('画面描述', { exact: true });
      await description.fill('查看');
      await description.pressSequentially('@');
      await page.getByRole('option', { name: '@图2', exact: true }).click();
      await expect(description.locator('.image-reference-mention')).toHaveText('@图2');
      await composer.getByRole('button', { name: '移除参考图 图1' }).click();
      await expect(description.locator('.image-reference-mention')).toHaveText('@图1');
    } finally {
      await app.close();
    }
  }));

test('reference upload and mention survive reopening the asset editor', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '测试角色',
      design: '原始描述',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const editor = page.getByLabel('画面描述', { exact: true });
      const composer = page.locator('.image-description-composer');
      const editorBoundsBefore = await composer.boundingBox();
      await editor.fill('长文本描述\n'.repeat(150));
      const editorBoundsAfter = await composer.boundingBox();
      expect(editorBoundsAfter!.height).toBeCloseTo(editorBoundsBefore!.height, 0);
      const layout = await composer.evaluate((element) => {
        const scrollArea = element.querySelector('.reference-description-editor')!;
        const toolbar = element.querySelector('.image-description-toolbar')!;
        return {
          scrolls: scrollArea.scrollHeight > scrollArea.clientHeight,
          toolbarBottom: toolbar.getBoundingClientRect().bottom,
          composerBottom: element.getBoundingClientRect().bottom,
        };
      });
      expect(layout.scrolls).toBe(true);
      expect(layout.toolbarBottom).toBeLessThanOrEqual(layout.composerBottom);
      const upload = composer.getByRole('button', { name: '上传参考图' });
      const expand = composer.getByRole('button', { name: '扩写', exact: true });
      await expect(expand).toHaveText('');
      await expect(composer.getByRole('button', { name: '生成', exact: true })).toBeVisible();
      await expect(upload).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await upload.hover();
      await expect(upload).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(composer.getByLabel('图片模型')).toHaveCSS('column-gap', '3px');
      await queueOpenDialog(app, { paths: [resolve('tests/fixtures/visuals/forest.png')] });
      await page.getByRole('button', { name: '上传参考图' }).click();
      await expect(page.getByLabel('已上传参考图')).toContainText('图1');
      await editor.fill('参考');
      await editor.pressSequentially('@');
      await expect(page.getByRole('listbox', { name: '选择参考图' })).toBeVisible();
      await page.screenshot({ path: '.cache/reference-mention-menu.png' });
      await page.getByRole('option', { name: '@图1' }).click();
      await expect(editor.locator('.image-reference-mention')).toHaveText('@图1');
      await expect(editor.locator('.image-reference-mention')).toHaveAttribute(
        'contenteditable',
        'false',
      );
      await expect
        .poll(
          async () =>
            page.evaluate(async (assetId) => {
              const response = await window.studio.assets.getDraft({ assetId });
              return response.ok ? response.value.content.design : '';
            }, asset.id),
          { timeout: 15000 },
        )
        .toContain('@[图1]');
      await page.getByRole('button', { name: '收起图片创作' }).click();
      await expect
        .poll(async () =>
          page.evaluate(async (assetId) => {
            const response = await window.studio.assets.getDraft({ assetId });
            return response.ok ? response.value.content.design : '';
          }, asset.id),
        )
        .toContain('@[图1]');
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      await expect(page.getByLabel('已上传参考图')).toContainText('图1');
      await expect(page.getByLabel('画面描述').locator('.image-reference-mention')).toHaveText(
        '@图1',
      );
      await page.getByRole('button', { name: '移除参考图 图1' }).click();
      await expect(page.getByLabel('画面描述').locator('.image-reference-mention')).toHaveCount(0);
      await expect(page.getByLabel('已上传参考图')).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));

test('referenced upload is included in the generated API request', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const { createServer } = await import('node:http');
    const { readFile } = await import('node:fs/promises');
    const { SettingsService } = await import('../../src/features/settings/service');
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    let requestPath = '';
    let submittedPrompt = '';
    let receivedImage: Buffer | undefined;
    const server = createServer(async (request, response) => {
      requestPath = request.url ?? '';
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const form = await new Request('http://image.test', {
        method: 'POST',
        headers: { 'Content-Type': request.headers['content-type']! },
        body: Buffer.concat(chunks),
      }).formData();
      submittedPrompt = String(form.get('prompt'));
      const image = form.get('image[]');
      if (image && typeof image !== 'string')
        receivedImage = Buffer.from(await image.arrayBuffer());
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
      name: '参考图 API',
      baseUrl: `http://127.0.0.1:${address.port}`,
      headers: [],
      enabled: true,
      models: [
        {
          id: 'image',
          name: '图像模型',
          model: 'image',
          kind: 'image',
          timeoutMs: 30000,
          imageOptions: { supportsReferences: true, maxReferences: 2 },
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '测试角色',
      design: '原始描述',
      prompt: '',
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const description = page.getByLabel('画面描述', { exact: true });
      await expect(description).toHaveAttribute('contenteditable', 'true');
      const path = resolve('tests/fixtures/visuals/forest.png');
      await queueOpenDialog(app, { paths: [path] });
      await page.getByRole('button', { name: '上传参考图' }).click();
      await expect(page.getByLabel('已上传参考图')).toContainText('图1');
      await description.fill('参考 ');
      await description.pressSequentially('@');
      await page.getByRole('option', { name: '@图1' }).click();
      await page.getByRole('button', { name: '生成', exact: true }).click();
      await expect.poll(() => requestPath, { timeout: 30000 }).toBe('/images/edits');
      expect(receivedImage).toEqual(await readFile(path));
      expect(submittedPrompt).toContain('第 1 张参考图：@图1');
      expect(submittedPrompt).not.toContain('@[图1]');
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));
