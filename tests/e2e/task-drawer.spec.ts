import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('global task drawer preserves drafts and stops uncertain follow-up without resubmitting', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    let submissions = 0;
    const server = createServer((request, response) => {
      request.resume();
      if (request.method === 'POST') submissions++;
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify(request.url === '/queue' ? { queue_running: [], queue_pending: [] } : {}),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing local server');
    fixture.db.put('comfy_service', 'task-service', {
      name: '离线测试服务',
      baseUrl: `http://127.0.0.1:${address.port}`,
      headers: [],
      enabled: true,
    });
    const workflow = fixture.db.put('workflow', 'task-workflow', {
      name: '测试图片工作流',
      outputType: 'image',
      serviceId: 'task-service',
      enabled: true,
      template: {},
      mappings: [],
      outputNodes: [],
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
    }).data;
    fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Zara',
      prompt: 'Saved prompt',
    });
    const jobId = randomUUID();
    fixture.db.put('job', jobId, {
      projectId: fixture.project.id,
      assetId: asset.id,
      status: 'unknown',
      error: '尚无法确认服务是否接受任务，请核对服务队列，系统不会重复提交。',
      snapshot: {
        serviceId: 'task-service',
        workflow,
        execution: { provider: 'comfyui', serviceName: '离线测试服务' },
        prompt: 'Saved prompt',
      },
      correlationId: randomUUID(),
      sourceRevision: asset.revision,
      resultIds: [],
    });
    const otherProject = fixture.projects.create({ name: '另一个项目' });
    fixture.projects.rememberOpened(fixture.project.id);
    fixture.db.put('job', randomUUID(), {
      projectId: otherProject.id,
      status: 'succeeded',
      snapshot: { imageApi: { modelName: '其他生图模型' }, description: '其他项目的图片' },
      resultIds: [],
    });
    fixture.db.put(
      'image_creation',
      randomUUID(),
      {
        projectId: fixture.project.id,
        source: 'openai',
        name: '独立图片创作',
        model: '独立图片模型',
        assetType: 'scene',
        prompt: 'Existing request only',
        size: '1024x1024',
        status: 'unknown',
        error: '请求结果不明，不会自动重复提交。',
        fileIds: [],
        saved: {},
      },
      0,
      fixture.project.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const header = page.locator('.header-right');
      const tasks = header.getByRole('button', { name: '任务', exact: true });
      const settings = header.getByRole('button', { name: '打开设置', exact: true });
      await expect(tasks).toBeVisible();
      const taskBounds = await tasks.boundingBox();
      const settingsBounds = await settings.boundingBox();
      expect(taskBounds!.x + taskBounds!.width).toBeLessThanOrEqual(settingsBounds!.x);
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 Zara', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑', exact: true });
      const prompt = editor.getByLabel('画面描述', { exact: true });
      await prompt.fill('Unsaved draft survives opening tasks');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await tasks.click();
      const drawer = page.getByRole('dialog', { name: '任务', exact: true });
      await expect(drawer).toBeVisible();
      // 默认显示全部任务，按创建日期分组；每个任务用图标区分图片和视频，失败原因直接显示。
      const scopeTabs = drawer.getByRole('tablist', { name: '任务范围', exact: true });
      await expect(scopeTabs.getByRole('tab', { name: '全部', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(drawer.getByRole('region', { name: '今天', exact: true })).toBeVisible();
      await expect(drawer).toContainText('另一个项目');
      await expect(drawer).toContainText('其他生图模型');
      await expect(
        drawer.getByRole('region', { name: '任务：其他项目的图片', exact: true }),
      ).toContainText('图片 API');
      const task = drawer.getByRole('region', { name: '任务：Zara', exact: true });
      await expect(task.getByTitle('图片任务')).toBeVisible();
      await expect(task).toContainText('请核对服务队列');
      await scopeTabs.getByRole('tab', { name: '进行中', exact: true }).click();
      await expect(
        drawer.getByRole('region', { name: '任务：其他项目的图片', exact: true }),
      ).toHaveCount(0);
      await expect(task).toBeVisible();
      await scopeTabs.getByRole('tab', { name: '全部', exact: true }).click();
      await task.getByRole('button', { name: '停止跟进', exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: '停止任务跟进', exact: true });
      await expect(confirmation).toContainText('不会取消远端任务');
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await expect(task.getByRole('button', { name: '停止跟进', exact: true })).toBeVisible();
      await task.getByRole('button', { name: '停止跟进', exact: true }).click();
      await confirmation.getByRole('button', { name: '停止跟进', exact: true }).click();
      await expect(task).toContainText('已停止跟进');
      await expect(task.getByRole('button', { name: '停止跟进', exact: true })).toHaveCount(0);
      const creationTask = drawer.getByRole('region', { name: '任务：独立图片创作', exact: true });
      await expect(creationTask).toContainText('独立图片模型');
      await creationTask.getByRole('button', { name: '停止跟进', exact: true }).click();
      await confirmation.getByRole('button', { name: '停止跟进', exact: true }).click();
      await expect(creationTask).toContainText('已停止跟进');
      await drawer.getByRole('button', { name: '关闭任务', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 Zara', exact: true }).click();
      await expect(prompt).toHaveText('Unsaved draft survives opening tasks');
      await expect(editor.getByRole('button', { name: '待核实', exact: true })).toHaveCount(0);
      await expect(editor.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
      expect(submissions).toBe(0);
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await tasks.click();
      await expect(task).toContainText('已停止跟进');
      await drawer.getByRole('button', { name: '关闭任务', exact: true }).click();
      const storedAsset = await page.evaluate(
        async ({ projectId, assetId }) => {
          const library = await window.studio.assets.list({ projectId });
          if (!library.ok) throw Error(library.error.message);
          return library.value.assets.find((item) => item.id === assetId);
        },
        { projectId: fixture.project.id, assetId: asset.id },
      );
      expect(storedAsset?.prompt).toBe('Saved prompt');
      const lastEdit = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, asset.id);
      expect(lastEdit.content.design).toBe('Unsaved draft survives opening tasks');
      await page.reload();
      await tasks.click();
      await expect(task).toContainText('已停止跟进');
      expect(submissions).toBe(0);
      await page.screenshot({ path: 'docs/verification/screenshots/task-drawer.png' });
    } finally {
      await application.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
