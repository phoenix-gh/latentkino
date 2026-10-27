import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SettingsService } from '../../src/features/settings/service';
import { openDatabase } from '../../src/storage/database';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';

const SCREENSHOT_DIRECTORY = join(tmpdir(), 'mk-image-creation-unified-20261027');
const PNG_IMAGE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

test('image creation template tools preserve reusable templates and preview the current visual description', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      brief: '短发女孩',
      design: '用户已确认的黄色雨衣设定',
      prompt: '原有图片提示词',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '资产模板库', exact: true }).click();
      const library = page.getByRole('dialog', { name: '资产模板库', exact: true });
      await library.getByRole('button', { name: '新建模板', exact: true }).click();
      await library.getByLabel('模板名称', { exact: true }).fill('可复用头像模板');
      await selectOption(library.getByLabel('模板环节', { exact: true }), 'imagePrompt');
      await library.getByLabel('系统提示词模板', { exact: true }).fill('请写单张头像');
      await library.getByLabel('任务提示词模板', { exact: true }).fill('{{asset_design}}');
      await library.getByRole('button', { name: '保存为新模板', exact: true }).click();
      await expect(library.getByRole('button', { name: /选择模板 可复用头像模板/ })).toBeVisible();
      await library.getByRole('button', { name: '关闭资产模板库', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 小雨', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      await editor.getByLabel('画面描述', { exact: true }).fill('尚未保存的蓝色雨衣\n圆形纽扣');
      await page.getByRole('button', { name: '模板工具', exact: true }).click();
      const tools = page.getByRole('dialog', { name: '图片创作模板', exact: true });
      await selectOption(tools.getByLabel('图片提示词模板', { exact: true }), {
        label: '可复用头像模板 · v1',
      });
      await tools.getByRole('button', { name: '管理模板库', exact: true }).click();
      await selectOption(library.getByLabel('模板环节', { exact: true }), 'imagePrompt');
      await library.getByRole('button', { name: /选择模板 可复用头像模板/ }).click();
      await library.getByRole('button', { name: '当前资产预览', exact: true }).click();
      await expect(library.getByLabel('完整任务提示词预览')).toHaveValue(
        '尚未保存的蓝色雨衣\n圆形纽扣',
      );
      await library.getByRole('button', { name: '关闭资产模板库', exact: true }).click();
      await tools.getByRole('button', { name: '完成', exact: true }).click();
      await expect(editor.getByLabel('图片提示词', { exact: true })).toHaveCount(0);
      await expect(
        page.locator('.image-creation-editor-heading').getByText('已自动保存', { exact: true }),
      ).toBeVisible({ timeout: 15000 });
      const lastEdit = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, asset.id);
      expect(lastEdit.content.design).toBe('尚未保存的蓝色雨衣\n圆形纽扣');
      expect(lastEdit.content.prompt).toBe('原有图片提示词');
      expect(fixture.db.require<typeof asset>('asset', asset.id).design).toBe(
        '用户已确认的黄色雨衣设定',
      );
    } finally {
      await application.close();
    }
    const reopened = await launchDesktop(fixture.root);
    try {
      const page = await reopened.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '资产模板库', exact: true }).click();
      await selectOption(page.getByLabel('模板环节', { exact: true }), 'imagePrompt');
      await expect(page.getByRole('button', { name: /选择模板 可复用头像模板/ })).toBeVisible();
    } finally {
      await reopened.close();
    }
  }));

test('simple description expands through one text request and image generation fills its template without another text request', async () =>
  withContinuousFixture(async (fixture) => {
    const textRequests: { messages: { role: string; content: string }[] }[] = [];
    const imageRequests: { prompt: string; model: string }[] = [];
    const unexpectedPaths: string[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/v1/chat/completions') {
        textRequests.push(JSON.parse(body));
        response.end(
          JSON.stringify({ choices: [{ message: { content: '短发女孩，蓝色雨衣\n圆形纽扣。' } }] }),
        );
      } else if (request.url === '/v1/images/generations') {
        imageRequests.push(JSON.parse(body));
        response.end(JSON.stringify({ data: [{ b64_json: PNG_IMAGE }] }));
      } else {
        unexpectedPaths.push(request.url ?? '');
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '本地文字及图片模型',
      baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'writer',
          name: '扩写模型',
          model: 'writer',
          capabilities: ['text'],
          timeoutMs: 3000,
        },
        {
          id: 'artist',
          name: '图片模型',
          model: 'artist',
          capabilities: ['image'],
          imageOptions: { sizes: ['1024x1024'] },
          timeoutMs: 3000,
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'artist' },
    });
    const templates = new AssetTemplateService(fixture.db);
    const designTemplate = templates.create({
      name: '简单描述扩写',
      description: '',
      assetType: 'character',
      stage: 'design',
      systemPrompt: '根据简单描述扩写完整画面。',
      taskPrompt: '简单描述：{{asset_description}}',
    });
    const imageTemplate = templates.create({
      name: '直接画面提示词',
      description: '',
      assetType: 'character',
      stage: 'imagePrompt',
      systemPrompt: '原样保留确认后的画面要求。',
      taskPrompt: '完整画面：{{asset_design}}',
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      brief: '短发女孩穿雨衣',
      design: '此前的画面描述',
      prompt: '',
      templateSelections: {
        design: designTemplate.versions[0].id,
        imagePrompt: imageTemplate.versions[0].id,
      },
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 小雨', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      const description = editor.getByLabel('画面描述', { exact: true });
      await expect(description).toHaveText('此前的画面描述');
      await editor.getByRole('button', { name: '扩写', exact: true }).click();
      const simple = page.getByRole('dialog', { name: '简单描述', exact: true });
      await simple.getByLabel('简单描述', { exact: true }).fill('短发女孩，蓝色雨衣，圆形纽扣');
      await simple.getByRole('button', { name: '扩写画面描述', exact: true }).click();
      await expect(simple).toHaveCount(0);
      await expect(description).toHaveText('短发女孩，蓝色雨衣\n圆形纽扣。', {
        useInnerText: true,
      });
      expect(textRequests).toHaveLength(1);
      expect(textRequests[0].messages.map((message) => message.content).join('\n')).toContain(
        '短发女孩，蓝色雨衣，圆形纽扣',
      );
      await description.fill('手工确认：蓝色雨衣\n保留圆纽扣。');
      await editor.getByRole('button', { name: '生成', exact: true }).click();
      await expect(editor.locator('.image-stage img')).toBeVisible({ timeout: 20000 });
      expect(textRequests).toHaveLength(1);
      expect(imageRequests).toHaveLength(1);
      expect(imageRequests[0].prompt).toBe(
        '原样保留确认后的画面要求。\n\n完整画面：手工确认：蓝色雨衣\n保留圆纽扣。',
      );
      const stored = await page.evaluate(async (assetId) => {
        const draft = await window.studio.assets.getDraft({ assetId });
        if (!draft.ok) throw Error(draft.error.message);
        const library = await window.studio.assets.list({ projectId: draft.value.projectId });
        if (!library.ok) throw Error(library.error.message);
        return {
          draft: draft.value,
          version: library.value.versions.find((version) => version.assetId === assetId),
        };
      }, asset.id);
      expect(stored.draft.content).toMatchObject({
        brief: '短发女孩，蓝色雨衣，圆形纽扣',
        design: '手工确认：蓝色雨衣\n保留圆纽扣。',
        promptFormat: 'complete',
      });
      expect(stored.version?.contentSnapshot?.prompt).toBe(imageRequests[0].prompt);
      expect(fixture.db.require<typeof asset>('asset', asset.id).design).toBe('此前的画面描述');
      await expect(editor.getByRole('button', { name: '预览最终提示词', exact: true })).toHaveCount(
        0,
      );
      await editor.getByRole('button', { name: '生成历史', exact: true }).click();
      const history = page.getByRole('dialog', { name: '生成历史 · 小雨', exact: true });
      await history.getByText('生成快照', { exact: true }).click();
      await expect(history).toContainText(imageRequests[0].prompt);
      mkdirSync(SCREENSHOT_DIRECTORY, { recursive: true });
      await page.screenshot({
        path: join(SCREENSHOT_DIRECTORY, 'image-creation-template-snapshot-1280.png'),
      });
      expect(unexpectedPaths).toEqual([]);
    } finally {
      await application.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));
test('settings show asset template examples before any project exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-empty-assets-'));
  const database = openDatabase(join(root, 'studio.sqlite'));
  const application = await launchDesktop(root);
  try {
    const page = await application.firstWindow();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '资产模板库', exact: true }).click();
    const library = page.getByRole('region', { name: '资产模板管理', exact: true });
    await library.getByRole('button', { name: '示例预览', exact: true }).click();
    // 内置模板内容可在 Markdown 文件中修改，这里只检查一定会出现的示例资产名称。
    await expect(library.getByLabel('完整任务提示词预览')).toHaveValue(/示例资产/);
    await expect(library.getByRole('button', { name: '当前资产预览', exact: true })).toBeDisabled();
    expect(database.list('project')).toHaveLength(0);
    expect(database.list('asset')).toHaveLength(0);
  } finally {
    await application.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an asset opens the archived template version it actually uses', async () =>
  withContinuousFixture(async (fixture) => {
    const templates = new AssetTemplateService(fixture.db);
    const custom = templates.create({
      name: '已归档角色设定',
      description: '保留旧设定',
      assetType: 'character',
      stage: 'design',
      systemPrompt: '原版独有的美术规则',
      taskPrompt: '{{asset_description}}',
    });
    fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      brief: '短发',
      templateSelections: { design: custom.versions[0].id },
    });
    templates.archive({ templateId: custom.id, expectedRevision: custom.revision });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 小雨', exact: true }).click();
      await page.getByRole('button', { name: '模板工具', exact: true }).click();
      const tools = page.getByRole('dialog', { name: '图片创作模板', exact: true });
      await expect(tools.getByLabel('美术设计模板', { exact: true })).toHaveAttribute(
        'data-value',
        custom.versions[0].id,
      );
      await tools.getByRole('button', { name: '管理模板库', exact: true }).click();
      const library = page.getByRole('dialog', { name: '资产模板库', exact: true });
      await expect(library.getByLabel('模板名称', { exact: true })).toHaveValue('已归档角色设定');
      await expect(library.getByLabel('系统提示词模板', { exact: true })).toHaveValue(
        '原版独有的美术规则',
      );
      await expect(library.getByLabel('系统提示词模板', { exact: true })).toHaveAttribute(
        'readonly',
        '',
      );
      await library.getByRole('button', { name: '复制为自定义模板', exact: true }).click();
      await expect(library.getByLabel('模板名称', { exact: true })).toHaveValue(
        '已归档角色设定（副本）',
      );
    } finally {
      await application.close();
    }
  }));
