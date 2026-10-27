import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import type { LlmLogEntry } from '../../src/shared/llm-log';
function isLlmLogEntry(value: unknown): value is LlmLogEntry {
  return (
    value !== null &&
    typeof value === 'object' &&
    'id' in value &&
    'request' in value &&
    'status' in value
  );
}

test('global Console shows pending and completed network requests without losing the editing draft', async () => {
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
  try {
    const page = await app.firstWindow();
    const consoleValues: Promise<unknown[]>[] = [];
    page.on('console', (message) => {
      consoleValues.push(Promise.all(message.args().map((argument) => argument.jsonValue())));
    });
    const capturedEntries = async () =>
      (await Promise.all(consoleValues)).flat().filter(isLlmLogEntry);
    await page.getByLabel('创意描述').fill('尚未保存的创意');
    await expect(page.getByRole('button', { name: 'Log', exact: true })).toHaveCount(0);
    expect(await capturedEntries()).toEqual([]);
    await page.evaluate((id) => {
      (window as any).logTest = window.studio.settings.testModel({ providerId: id, modelId: 'm' });
    }, provider.id);
    await expect
      .poll(async () => (await capturedEntries()).map((entry) => entry.status))
      .toEqual(['pending']);
    const pending = (await capturedEntries())[0];
    expect(pending.context.stage).toBe('模型连接测试');
    const logged = pending.request;
    expect(logged.messages).toEqual([{ role: 'user', content: 'Reply OK.' }]);
    await expect.poll(() => !!release).toBe(true);
    release!();
    await expect
      .poll(async () => (await capturedEntries()).map((entry) => entry.status))
      .toEqual(['pending', 'succeeded']);
    const completed = (await capturedEntries())[1];
    expect(completed.id).toBe(pending.id);
    expect(completed.httpStatus).toBe(200);
    expect(completed.response).toMatchObject({ choices: [{ message: { content: 'OK' } }] });
    expect(await page.evaluate(() => (window as any).logTest)).toMatchObject({ ok: true });
    expect(logged).toEqual(received);
    await expect(page.getByLabel('创意描述')).toHaveValue('尚未保存的创意');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
  } finally {
    release?.();
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
