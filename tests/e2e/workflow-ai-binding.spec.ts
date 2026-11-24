import { openWorkflowSection } from './helpers/workflow-editor';
import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { openDatabase } from '../../src/storage/database';
import { SettingsService } from '../../src/features/settings/service';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('AI analyzes an imported draft through the configured model and fills editable binding controls', async () => {
  // 隐藏 Electron 窗口的多轮下拉交互逐步完成约需一分钟，为后续输出节点勾选和保存留出总预算。
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-ai-bind-'));
  let calls = 0;
  let hold = false;
  let release: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    expect(request.model).toBe('binding-model');
    calls++;
    if (hold) await new Promise<void>((r) => (release = r));
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                bindings: [
                  { source: 'prompt', nodeId: '1', input: 'text', reason: '正向提示词文本节点' },
                  { source: 'aspectRatio', nodeId: '2', input: 'ratio' },
                  { source: 'width', nodeId: '2', input: 'width' },
                  { source: 'fps', nodeId: 'missing', input: 'fps' },
                ],
                warnings: ['请核对模型是否接受比例文本。'],
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} });
  const provider = settings.saveProvider({
    name: '测试分析提供商',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    models: [{ id: 'model', name: '分析模型', model: 'binding-model', timeoutMs: 30000 }],
    enabled: true,
  });
  settings.setDefaultModel({ providerId: provider.id, modelId: 'model' });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const executablePath = process.env.MK_STUDIO_TEST_EXE;
  const app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    const widthDialog = page.getByRole('dialog', { name: '宽度绑定设置', exact: true });
    const aspectDialog = page.getByRole('dialog', { name: '画面比例绑定设置', exact: true });
    const promptDialog = page.getByRole('dialog', { name: '提示词绑定设置', exact: true });
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
    await page.getByLabel('工作流名称', { exact: true }).fill('AI绑定验证');
    await openWorkflowSection(page, '工作流');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '1': { class_type: 'Text', inputs: { text: 'sample' } },
        '2': { class_type: 'Video', inputs: { ratio: '16:9', width: 1920 } },
        '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
      }),
    );
    await openWorkflowSection(page, '参数设置');
    await page.getByRole('button', { name: '设置宽度绑定', exact: true }).click();
    await widthDialog.getByRole('button', { name: '添加目标', exact: true }).click();
    await selectOption(page.getByLabel('宽度 目标 1 节点'), '2');
    await selectOption(page.getByLabel('宽度 目标 1 输入'), 'width');
    await widthDialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: 'AI 自动绑定', exact: true }).click();
    // AI 结果只更新概览状态，设置仍由用户主动打开。
    await expect(
      page.getByLabel('参数：提示词', { exact: true }).getByText('已绑定 1 项', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('dialog', { name: /绑定设置$/ })).toHaveCount(0);
    await page.getByRole('button', { name: '设置宽度绑定', exact: true }).click();
    await expect(page.getByLabel('宽度 目标 1 输入')).toHaveAttribute('data-value', 'width');
    await expect(page.getByLabel('宽度 目标 2 节点')).toHaveCount(0);
    await widthDialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '设置画面比例绑定', exact: true }).click();
    await expect(page.getByLabel('画面比例 目标 1 输入')).toHaveAttribute('data-value', 'ratio');
    await aspectDialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '设置提示词绑定', exact: true }).click();
    await expect(page.getByLabel('提示词 目标 1 节点')).toHaveAttribute('data-value', '1');
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByText('查看分析依据与需核对项', { exact: true }).click();
    await expect(page.getByText('忽略不存在的输入：missing.fps', { exact: true })).toBeVisible();
    hold = true;
    await page.getByRole('button', { name: 'AI 自动绑定', exact: true }).click();
    await expect.poll(() => calls).toBe(2);
    await page.getByRole('button', { name: '设置提示词绑定', exact: true }).click();
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '2');
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    release?.();
    await expect(
      page.getByText('分析期间工作流内容已改变，未应用旧建议，请重新分析。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '设置提示词绑定', exact: true }).click();
    await expect(page.getByLabel('提示词 目标 1 节点')).toHaveAttribute('data-value', '2');
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '1');
    await selectOption(page.getByLabel('提示词 目标 1 输入'), 'text');
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    await openWorkflowSection(page, '工作流');
    await page.getByLabel('3 · SaveVideo', { exact: true }).check();
    await page.getByRole('button', { name: '保存工作流', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(calls).toBe(2);
  } finally {
    release?.();
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
