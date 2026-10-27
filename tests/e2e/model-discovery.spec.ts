import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('provider model discovery allows selecting models and saving without duplicates', async () => {
  test.setTimeout(60000);
  const root = mkdtempSync(join(tmpdir(), 'mk-model-list-')),
    requests: any[] = [],
    server = createServer((req, res) => {
      requests.push({ url: req.url, headers: req.headers });
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify(
          req.url?.endsWith('/models')
            ? { data: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-a' }] }
            : req.url?.endsWith('/responses')
              ? {
                  status: 'completed',
                  output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
                }
              : { choices: [{ message: { content: 'OK' } }] },
        ),
      );
    });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>,
    app = await electron.launch({
      args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
      env: { ...env, MK_STUDIO_DATA: root, MK_STUDIO_TEST: '1' },
    });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '新增提供商', exact: true }).first().click();
    await expect(page.getByLabel(/^接口类型/)).toHaveAttribute('data-value', 'chat-completions');
    await selectOption(page.getByLabel(/^接口类型/), 'responses');
    await page.getByLabel('提供商名称', { exact: true }).fill('Test');
    await page.getByLabel(/API 基址/).fill(`http://127.0.0.1:${(server.address() as any).port}/v1`);
    await page.getByLabel(/API Key/).fill('mock-key');
    await page.getByRole('button', { name: '获取模型列表', exact: true }).click();
    await expect(
      page.getByText('已获取 2 个模型，选择后添加，保存提供商后生效。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('checkbox', { name: 'model-a', exact: true }).check();
    await page.getByRole('button', { name: '添加所选模型', exact: true }).click();
    await expect(page.getByLabel('实际模型名称', { exact: true })).toHaveValue('model-a');
    await page.getByRole('button', { name: '获取模型列表', exact: true }).click();
    await expect(
      page.getByRole('checkbox', { name: 'model-a（已添加）', exact: true }),
    ).toBeDisabled();
    await page.getByRole('checkbox', { name: 'model-b', exact: true }).check();
    await page.getByRole('button', { name: '添加所选模型', exact: true }).click();
    await expect(page.getByLabel('实际模型名称', { exact: true })).toHaveCount(2);
    await page.getByRole('button', { name: '保存提供商', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '新增 LLM 提供商' })).toHaveCount(0);
    const result = await page.evaluate(() => window.studio.settings.list());
    expect(result).toMatchObject({
      ok: true,
      value: { providers: [{ models: [{ model: 'model-a' }, { model: 'model-b' }] }] },
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      url: '/v1/models',
      headers: { authorization: 'Bearer mock-key' },
    });
    await page.getByRole('button', { name: '测试连接', exact: true }).first().click();
    await expect(page.getByText('Test / model-a 连接测试通过。', { exact: true })).toBeVisible();
    expect(requests.at(-1).url).toBe('/v1/responses');
    await page.getByRole('button', { name: '编辑', exact: true }).first().click();
    await expect(page.getByLabel(/^接口类型/)).toHaveAttribute('data-value', 'responses');
    await page.getByText('调用参数', { exact: true }).first().click();
    await expect(page.getByLabel('输出长度字段', { exact: true }).first()).toHaveValue(
      'max_output_tokens',
    );
    await selectOption(page.getByLabel(/^接口类型/), 'chat-completions');
    await page.getByRole('button', { name: '保存提供商', exact: true }).click();
    await page.getByRole('button', { name: '测试连接', exact: true }).first().click();
    await expect.poll(() => requests.at(-1).url).toBe('/v1/chat/completions');
  } finally {
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
