import { closeDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { AssetService } from '../../src/features/assets/service';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
test('分镜段可以并行编写且不会丢失另一段的草稿', async () => {
  test.setTimeout(90000);
  const data = mkdtempSync(join(tmpdir(), 'mk-llm-loading-')),
    requests: any[] = [],
    responses: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    responses.push(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const reply = (content: string, status = 200) => {
    const res = responses.shift();
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify(
        status === 200 ? { choices: [{ message: { content } }] } : { error: 'test failure' },
      ),
    );
  };
  const db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} }),
    p = ps.create({ name: 'Loading' }),
    v = ps.createVideo({ projectId: p.id, title: 'Loading', brief: 'brief' });
  settings.saveProvider({
    name: 'mock',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 30000 }],
  });
  const service = settings.saveComfyService({
      name: 'mock service',
      baseUrl: 'http://localhost:8188',
      headers: [],
      enabled: true,
    }),
    workflow = new WorkflowService(db).save({
      name: 'workflow',
      serviceId: service.id,
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: { text: '' } } },
      mappings: [],
    });
  ps.save({ ...p, videoWorkflowId: workflow.id });
  db.put(
    'video',
    v.id,
    { ...v, stageStates: { brief: 'confirmed', assets: 'confirmed' } },
    v.revision,
  );
  const [s] = seedStoryboard(
    db,
    ps,
    new AssetService(db, join(data, 'media')),
    v.id,
    [
      ['第一段', 'shot'],
      ['第二段', 'other shot'],
      ['第三段', 'third shot'],
    ].map(([title, description]) => ({
      title,
      description,
      seconds: 5,
      shots: [{ start: 0, end: 5, text: description }],
    })),
  );
  db.put(
    'stage',
    'script',
    { videoId: v.id, stage: 'script', content: 'script', status: 'confirmed' },
    0,
    v.id,
  );
  db.close();
  const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>,
    app = await electron.launch({
      args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
      env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    const first = page.getByRole('button', { name: '编辑分镜 1：第一段' });
    const second = page.getByRole('button', { name: '编辑分镜 2：第二段' });
    await first.click();
    await page.getByRole('button', { name: '编写最终提示词' }).click();
    await expect.poll(() => requests.length).toBe(1);
    await expect(page.getByLabel('分镜段名称')).toBeDisabled();
    await expect(second).toBeEnabled();
    await second.click();
    await expect(page.getByLabel('分镜段名称')).toBeEnabled();
    await page.getByLabel('分镜段名称').fill('第二段已编辑');
    await page.getByRole('button', { name: '编写最终提示词' }).click();
    await expect.poll(() => requests.length).toBe(2);
    await page.getByRole('button', { name: '编辑分镜 3：第三段' }).click();
    await page.getByLabel('分镜段名称').fill('第三段未保存');
    await page.getByLabel('最终提示词 · English').fill('third unsaved prompt');
    reply(JSON.stringify({ zh: '第一段中文', en: 'first result' }));
    await expect(first.getByText('处理中…')).toHaveCount(0);
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第三段未保存');
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('third unsaved prompt');
    reply(JSON.stringify({ zh: '第二段中文', en: 'second result' }));
    await expect(
      page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).getByText('处理中…'),
    ).toHaveCount(0);
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第三段未保存');
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('third unsaved prompt');
    await page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('second result');
    await first.click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('first result');
    await page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).click();
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第二段已编辑');
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await page.getByRole('button', { name: '编写宫格提示词' }).click();
    await expect.poll(() => requests.length).toBe(3);
    await first.click();
    await page.getByRole('button', { name: '编写宫格提示词' }).click();
    await expect.poll(() => requests.length).toBe(4);
    await page.getByRole('button', { name: '编辑分镜 3：第三段未保存' }).click();
    await page.getByLabel('分镜段名称').fill('第三段继续编辑');
    reply(JSON.stringify({ zh: '第二段图片', en: 'second image' }));
    await expect(
      page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).getByText('处理中…'),
    ).toHaveCount(0);
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第三段继续编辑');
    reply(JSON.stringify({ zh: '第一段图片', en: 'first image' }));
    await expect(first.getByText('处理中…')).toHaveCount(0);
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第三段继续编辑');
    await first.click();
    await expect(page.getByLabel('中文宫格提示词')).toHaveText('第一段图片');
    await page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).click();
    await expect(page.getByLabel('中文宫格提示词')).toHaveText('第二段图片');

    // 模拟已入队的视频任务，确认只有所属分镜被锁定。
    await app.evaluate(
      ({ ipcMain, BrowserWindow }, { videoId, segmentId, projectId }) => {
        const handlers = (ipcMain as any)._invokeHandlers;
        const original = handlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          const result = await original(event, method, input);
          if (method === 'videos.get' && input.videoId === videoId && result.ok) {
            result.value.jobs.push({
              id: 'active-test-job',
              videoId,
              segmentId,
              projectId,
              status: 'running',
              snapshot: {},
              resultIds: [],
              revision: 1,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
          }
          return result;
        });
        BrowserWindow.getAllWindows()[0].webContents.send('studio:event', { type: 'job.updated' });
      },
      { videoId: v.id, segmentId: s.id, projectId: p.id },
    );
    await expect(first.getByText('生成中')).toBeVisible();
    await first.click();
    await expect(page.getByLabel('分镜段名称')).toBeDisabled();
    await page.getByRole('button', { name: '编辑分镜 2：第二段已编辑' }).click();
    await expect(page.getByLabel('分镜段名称')).toBeEnabled();
  } finally {
    for (const response of responses) response.end('{}');
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
