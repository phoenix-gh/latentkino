import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { chooseCloudProvider } from './helpers/cloud';
import { launchDesktop } from './helpers/desktop';
import { openWorkflowSection } from './helpers/workflow-editor';

test('桌面端可从 Web 源站浏览导入插件源/模型源，导入在线工作流自动补齐依赖源', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/sources') {
        res.end(
          JSON.stringify({
            schemaVersion: 'mk-sources-hub-v1',
            plugins: [
              {
                id: 'web-p1',
                repo: 'https://github.com/mk-web/ComfyUI-OnlinePlugin',
                name: 'ComfyUI-OnlinePlugin',
                description: 'Web 平台维护的在线插件',
                tags: ['视频'],
              },
            ],
            models: [
              {
                id: 'web-m1',
                category: 'loras',
                name: 'online_demo_lora.safetensors',
                url: 'https://example.test/models/online_demo_lora.safetensors',
                sizeLabel: '1.5 GB',
                description: 'Web 平台维护的在线 LoRA',
              },
            ],
          }),
        );
        return;
      }
      if (req.url?.startsWith('/api/workflows')) {
        const item = {
          id: 'wf-online-1',
          slug: 'online-cinematic-h3',
          name: '在线电影感 H3 工作流',
          tagline: '从官网一键导入并自动添加依赖源',
          category: 'h3',
          vramRequirement: '24GB VRAM',
          version: '1.0.0',
          plugins: [{ repo: 'https://github.com/mk-web/ComfyUI-WorkflowAutoPlugin' }],
          models: [
            {
              category: 'vae',
              name: 'online_auto_vae.safetensors',
              sourceUrl: 'https://example.test/models/online_auto_vae.safetensors',
            },
          ],
          workflowJson: JSON.stringify({
            '1': {
              class_type: 'VAELoader',
              inputs: { vae_name: 'online_auto_vae.safetensors' },
            },
            '2': { class_type: 'SaveVideo', inputs: { video: ['1', 0] } },
          }),
        };
        if (req.url.includes('slug=online-cinematic-h3')) {
          res.end(JSON.stringify({ schemaVersion: 'mk-workflow-hub-v1', item }));
        } else {
          res.end(JSON.stringify({ schemaVersion: 'mk-workflow-hub-v1', items: [item] }));
        }
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

    const app = await launchDesktop(fixture.root, undefined, { MK_STUDIO_WEB_HUB_URL: baseUrl });
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();

      // 1. 插件源：打开在线库浏览并点击导入。
      await page.getByRole('tab', { name: '插件源', exact: true }).click();
      const pluginPanel = page.getByRole('tabpanel', { name: '插件源' });
      await pluginPanel.getByRole('button', { name: '从在线库导入', exact: true }).click();
      const pluginDialog = page.getByRole('dialog', { name: '从在线库浏览并导入插件源' });
      const pluginRow = pluginDialog.getByRole('group', { name: 'mk-web/ComfyUI-OnlinePlugin' });
      await expect(pluginRow).toBeVisible();
      await pluginRow.getByRole('button', { name: '导入', exact: true }).click();
      await expect(pluginRow).toContainText('已导入');
      await pluginDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(
        pluginPanel.getByRole('group', { name: 'mk-web/ComfyUI-OnlinePlugin' }),
      ).toBeVisible();

      // 2. 模型源：打开在线库浏览并点击导入。
      await page.getByRole('tab', { name: '模型源', exact: true }).click();
      const modelPanel = page.getByRole('tabpanel', { name: '模型源' });
      await modelPanel.getByRole('button', { name: '从在线库导入', exact: true }).click();
      const modelDialog = page.getByRole('dialog', { name: '从在线库浏览并导入模型源' });
      const modelRow = modelDialog.getByRole('group', {
        name: 'loras/online_demo_lora.safetensors',
      });
      await expect(modelRow).toBeVisible();
      await modelRow.getByRole('button', { name: '导入', exact: true }).click();
      await expect(modelRow).toContainText('已导入');
      await modelDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(
        modelPanel.getByRole('group', { name: 'online_demo_lora.safetensors' }),
      ).toBeVisible();

      // 3. 工作流：从在线工作流库导入，自动添加依赖的插件源、云 GPU 插件清单和模型源并打开编辑器。
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      const workflowPanel = page.getByRole('tabpanel', { name: '工作流' });
      await workflowPanel
        .getByRole('button', { name: '从在线库导入', exact: true })
        .first()
        .click();
      const wfDialog = page.getByRole('dialog', { name: '从在线工作流库导入' });
      const wfRow = wfDialog.getByRole('group', { name: '在线电影感 H3 工作流' });
      await expect(wfRow).toContainText('1 个依赖插件');
      await expect(wfRow).toContainText('1 个依赖模型');
      await wfRow.getByRole('button', { name: '导入工作流', exact: true }).click();

      // 编辑器已载入工作流名称，且模型依赖已自动匹配收录。
      const editorDialog = page.getByRole('dialog');
      await expect(editorDialog.getByLabel('工作流名称', { exact: true })).toHaveValue(
        '在线电影感 H3 工作流',
      );
      await openWorkflowSection(page, '依赖模型');
      const modelSection = page.getByRole('region', { name: '依赖模型' });
      await expect(
        modelSection.getByRole('group', { name: 'online_auto_vae.safetensors' }),
      ).toContainText('已收录');
      await editorDialog.getByRole('button', { name: '取消', exact: true }).click();

      // 核对本地插件源与模型源已自动补齐该工作流的依赖项。
      await page.getByRole('tab', { name: '插件源', exact: true }).click();
      await expect(
        pluginPanel.getByRole('group', { name: 'mk-web/ComfyUI-WorkflowAutoPlugin' }),
      ).toBeVisible();
      await page.getByRole('tab', { name: '模型源', exact: true }).click();
      await expect(
        modelPanel.getByRole('group', { name: 'online_auto_vae.safetensors' }),
      ).toBeVisible();

      // 核对共享云 GPU 插件清单也已自动收录该依赖插件（供 Colab 与仙宫云自动安装）。
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, 'Google Colab');
      const colab = page.getByRole('dialog', { name: 'Colab 设置' });
      await colab.getByRole('button', { name: '插件列表' }).click();
      await expect(
        colab.getByRole('group', { name: 'mk-web/ComfyUI-WorkflowAutoPlugin' }),
      ).toBeVisible();
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }));
