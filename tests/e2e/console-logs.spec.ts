import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
test('LLM logs reach renderer console without a Log panel or log files; F12 opens DevTools', async () =>
  withContinuousFixture(async (f) => {
    const server = createServer((req, res) => {
      req.resume();
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK console-secret' } }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        entries: any[] = [];
      page.on('console', async (msg) => {
        if (msg.text().startsWith('[LLM]')) entries.push(await msg.args()[1].jsonValue());
      });
      await expect(page.getByRole('button', { name: 'Log', exact: true })).toHaveCount(0);
      const result = await page.evaluate(
        async (baseUrl) => {
          const saved = await window.studio.settings.saveProvider({
            name: 'Console test',
            baseUrl,
            apiKey: 'console-secret',
            headers: [],
            enabled: true,
            models: [{ id: 'console-model', name: 'm', model: 'm', timeoutMs: 3000 }],
          });
          if (!saved.ok) throw Error(saved.error.message);
          return window.studio.settings.testModel({
            providerId: saved.value.id,
            modelId: saved.value.models[0].id,
          });
        },
        `http://127.0.0.1:${(server.address() as any).port}`,
      );
      expect(result.ok).toBe(true);
      await expect.poll(() => entries.length).toBe(2);
      expect(entries.map((e) => e.status)).toEqual(['pending', 'succeeded']);
      expect(entries[0].request.messages[0].content).toBe('Reply OK.');
      expect(JSON.stringify(entries)).not.toContain('console-secret');
      expect(JSON.stringify(entries)).toContain('已隐藏');
      expect(existsSync(join(f.root, 'llm-logs'))).toBe(false);
      expect(existsSync(join(f.root, 'media', '.llm-logs'))).toBe(false);
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((w) => !w.webContents.isDevToolsOpened())!;
        w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F12' });
        w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F12' });
      });
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((w) => w.webContents.isDevToolsOpened()),
          ),
        )
        .toBe(true);
      await app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) w.webContents.closeDevTools();
      });
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
