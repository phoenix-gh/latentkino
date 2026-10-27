import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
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

test('LLM logs reach renderer console without a Log panel or log files; F12 opens DevTools', async () =>
  withContinuousFixture(async (fixture) => {
    const server = createServer((request, response) => {
      request.resume();
      response.end(
        JSON.stringify({ choices: [{ message: { content: 'OK console-secret\n第二行结果' } }] }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const consoleEvents: { type: string; text: string; values: Promise<unknown[]> }[] = [];
      page.on('console', (message) => {
        consoleEvents.push({
          type: message.type(),
          text: message.text(),
          values: Promise.all(message.args().map((argument) => argument.jsonValue())),
        });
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
      await expect
        .poll(() => consoleEvents.filter((event) => event.text.startsWith('[LLM] 完整日志')).length)
        .toBe(2);
      const consoleValues = await Promise.all(consoleEvents.map((event) => event.values));
      const entries = consoleValues.flat().filter(isLlmLogEntry);
      expect(entries.map((entry) => entry.status)).toEqual(['pending', 'succeeded']);
      expect(entries[0].id).toBe(entries[1].id);
      expect(entries[0].request.messages).toEqual([{ role: 'user', content: 'Reply OK.' }]);
      const groups = consoleEvents.filter((event) => event.type === 'startGroupCollapsed');
      expect(groups).toHaveLength(2);
      expect(groups[0].text).toContain('请求中');
      expect(groups[1].text).toContain('已完成');
      expect(groups.every((group) => group.text.includes(entries[0].id.slice(0, 8)))).toBe(true);
      expect(groups[1].text).toMatch(/\d+(?:\.\d+)? (?:ms|s)/);
      expect(consoleEvents.filter((event) => event.type === 'endGroup')).toHaveLength(2);
      expect(consoleEvents.some((event) => event.text.includes('user\nReply OK.'))).toBe(true);
      expect(
        consoleEvents.some((event) => event.text.includes('返回正文\nOK [已隐藏]\n第二行结果')),
      ).toBe(true);
      expect(JSON.stringify(consoleValues)).not.toContain('console-secret');
      expect(JSON.stringify(consoleValues)).toContain('已隐藏');
      expect(existsSync(join(fixture.root, 'llm-logs'))).toBe(false);
      expect(existsSync(join(fixture.root, 'media', '.llm-logs'))).toBe(false);
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find(
          (candidate) => !candidate.webContents.isDevToolsOpened(),
        )!;
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F12' });
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F12' });
      });
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((window) => window.webContents.isDevToolsOpened()),
          ),
        )
        .toBe(true);
      await app.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.closeDevTools();
      });
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
