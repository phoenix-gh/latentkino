import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron, type Locator } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
test('LLM trigger buttons spin only while their own request runs and recover after success or failure', async () => {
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
    v = ps.createVideo({ projectId: p.id, title: 'Loading', brief: 'brief' }),
    s = ps.workspace(v.id).segments[0];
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
  db.put('segment', s.id, { ...s, description: 'shot' }, s.revision);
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
    const page = await app.firstWindow(),
      start = async (button: Locator, count: number, confirmation = false) => {
        await button.click();
        if (confirmation) {
          await page
            .getByRole('alertdialog')
            .getByRole('button', { name: '确认', exact: true })
            .click();
        }
        await expect(button).toHaveAttribute('aria-busy', 'true');
        await expect(button.locator('.button-spinner')).toBeVisible();
        if (button === write) await expect(button).toBeEnabled();
        else await expect(button).toBeDisabled();
        await expect.poll(() => requests.length).toBe(count);
        if (button !== write) await button.evaluate((el: HTMLButtonElement) => el.click());
        expect(requests).toHaveLength(count);
      },
      done = async (button: Locator) => {
        await expect(button).toBeEnabled();
        await expect(button).not.toHaveAttribute('aria-busy', 'true');
        await expect(button.locator('.button-spinner')).toHaveCount(0);
      };
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await expect(page.getByRole('button', { name: '编辑翻译模板', exact: true })).toHaveCount(0);
    // 编写最终提示词时按钮保持加载。
    const write = page.getByRole('button', { name: '编写最终提示词', exact: true });
    await start(write, 1);
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).not.toHaveAttribute(
      'aria-busy',
      'true',
    );
    reply(JSON.stringify({ zh: '中文', en: 'English' }));
    await done(write);
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('English');
    await start(write, 2, true);
    await write.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(write).toHaveAttribute('aria-busy', 'true');
    await write.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '确认', exact: true }).click();
    await done(write);
    await expect(page.getByLabel('最终提示词 · English')).toHaveText('English');
    responses.shift().end('{}');
    const translation = page.getByTitle('以英文为源更新中文', { exact: true });
    await start(translation, 3);
    reply('翻译完成');
    await done(translation);
    await page.getByRole('tab', { name: /^中文/ }).click();
    await expect(page.getByLabel('最终提示词 · 中文')).toHaveText('翻译完成');
    await start(write, 4, true);
    reply('', 500);
    await done(write);
    await expect(page.getByText(/模型服务返回 HTTP 500/)).toBeVisible();
    const plan = page.getByRole('button', { name: '重新规划', exact: true });
    await start(plan, 5, true);
    reply(JSON.stringify([{ title: 'planned', description: 'planned shot', seconds: 5 }]));
    await done(plan);
    await expect(
      page.getByRole('button', { name: '编辑分镜 1：planned', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '创意与脚本', exact: true }).click();
    const generate = page.getByRole('button', { name: 'LLM 生成', exact: true });
    await start(generate, 6);
    reply('script');
    await done(generate);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const connection = page.getByRole('button', { name: '测试连接', exact: true });
    await start(connection, 7);
    reply('OK');
    await done(connection);
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    const binding = page.getByRole('button', { name: 'AI 自动绑定', exact: true });
    await start(binding, 8);
    reply(JSON.stringify({ bindings: [], warnings: [] }));
    await done(binding);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  } finally {
    for (const res of responses) res.end('{}');
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
