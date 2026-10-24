import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
test('global Log shows pending and completed network requests without losing the editing draft', async () => {
  test.setTimeout(45000);
  const data = mkdtempSync(join(tmpdir(), 'mk-log-ui-'));
  let release: (() => void) | undefined, received: any;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received = JSON.parse(raw);
    release = () => {
      if (res.writableEnded) return;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    };
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} }),
    p = ps.create({ name: '日志项目' });
  ps.createVideo({ projectId: p.id, title: '日志验证', brief: '原创意' });
  const provider = settings.saveProvider({
    name: '本地测试模型',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: '测试模型', model: 'mock', timeoutMs: 20000 }],
  });
  db.close();
  const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, value]) => k !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
      ),
    ) as Record<string, string>,
    executablePath = process.env.MK_STUDIO_TEST_EXE,
    app = await electron.launch({
      ...(executablePath
        ? { executablePath, args: [] }
        : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
      env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBoxSync = () => 1;
  });
  try {
    const page = await app.firstWindow();
    await page.getByLabel('创意描述').fill('尚未保存的创意');
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await expect(
      page.getByText('暂无请求日志。完成一次 LLM 请求后可在这里查看。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '关闭LLM 请求日志' }).click();
    await page.evaluate((id) => {
      (window as any).logTest = window.studio.settings.testModel({ providerId: id, modelId: 'm' });
    }, provider.id);
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await expect(page.getByRole('heading', { name: '模型连接测试 · 请求中' })).toBeVisible();
    const logged = JSON.parse(await page.getByLabel('实际请求 JSON').inputValue());
    expect(logged.messages).toEqual([{ role: 'user', content: 'Reply OK.' }]);
    await expect.poll(() => !!release).toBe(true);
    release!();
    await expect(page.getByRole('heading', { name: '模型连接测试 · 已返回' })).toBeVisible();
    await expect(page.getByLabel('实际返回内容')).toHaveValue(/OK/);
    expect(logged).toEqual(received);
    await page.getByRole('button', { name: '关闭LLM 请求日志' }).click();
    await expect(page.getByLabel('创意描述')).toHaveValue('尚未保存的创意');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
  } finally {
    release?.();
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
