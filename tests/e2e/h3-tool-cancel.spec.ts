import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SettingsService } from '../../src/features/settings/service';
import type { Job } from '../../src/shared/domain';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('视频制作可在整理提示词时取消，保留输入后再次提交也能取消排队任务', async () =>
  withContinuousFixture(async (fixture) => {
    let rewrites = 0;
    let rewriteClosed = false;
    let submissions = 0;
    let queued = false;
    const deletedPrompts: string[] = [];
    const server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/chat/completions') {
        rewrites++;
        req.resume();
        res.once('close', () => {
          rewriteClosed = true;
        });
        return;
      }
      if (req.url === '/prompt' && req.method === 'POST') {
        submissions++;
        queued = true;
        return void res.end(JSON.stringify({ prompt_id: 'test-prompt' }));
      }
      if (req.url === '/queue' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        deletedPrompts.push(...body.delete);
        queued = false;
      }
      if (req.url === '/queue')
        return void res.end(
          JSON.stringify({ queue_pending: queued ? [[1, 'test-prompt']] : [], queue_running: [] }),
        );
      if (req.url === '/system_stats') return void res.end(JSON.stringify({ system: {} }));
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      const settings = new SettingsService(fixture.db, fixture.root, {
        get: () => '',
        set: () => {},
      });
      settings.saveProvider({
        name: '文字模型',
        baseUrl: url + '/v1',
        enabled: true,
        headers: [],
        models: [{ id: 'm', name: 'm', model: 'm', timeoutMs: 60000 }],
      });
      const service = settings.saveComfyService({
        name: '本地测试',
        baseUrl: url,
        enabled: true,
        headers: [],
      });
      fixture.db.put('workflow', randomUUID(), {
        name: 'H3',
        enabled: true,
        outputType: 'video',
        modes: ['T2VA'],
        serviceId: service.id,
        template: {
          '1': {
            class_type: 'MiniMaxH3TextToVideo',
            inputs: { prompt: '', length: 0, width: 0, height: 0 },
          },
        },
        mappings: [
          { source: 'prompt', nodeId: '1', input: 'prompt' },
          { source: 'durationSeconds', nodeId: '1', input: 'length' },
          { source: 'width', nodeId: '1', input: 'width' },
          { source: 'height', nodeId: '1', input: 'height' },
        ],
        outputNodes: ['1'],
        minSeconds: 1,
        maxSeconds: 15,
        durationOptions: [],
        maxReferences: 9,
      });
      const app = await launchDesktop(fixture.root);
      try {
        const page = await app.firstWindow();
        await page.getByRole('tab', { name: '工具箱', exact: true }).click();
        const prompt = page.getByLabel('视频提示词', { exact: true });
        await prompt.fill('镜头跟随人物开门');
        const autoRewrite = page.getByLabel('自动整理为 H3 格式后生成');
        await autoRewrite.check();
        const generate = page.getByRole('button', { name: '生成视频', exact: true });
        await generate.click();
        await expect.poll(() => rewrites).toBe(1);
        await page.getByRole('button', { name: '取消提交', exact: true }).click();
        await expect(generate).toBeEnabled();
        await expect.poll(() => rewriteClosed).toBe(true);
        await expect(prompt).toHaveText('镜头跟随人物开门');
        expect(fixture.db.list('job')).toHaveLength(0);
        expect(submissions).toBe(0);
        await autoRewrite.uncheck();
        await generate.click();
        await expect.poll(() => submissions, { timeout: 15000 }).toBe(1);
        await page.getByRole('button', { name: '取消任务', exact: true }).click();
        await expect.poll(() => deletedPrompts).toEqual(['test-prompt']);
        expect(fixture.db.list<Job>('job')).toEqual([
          expect.objectContaining({ status: 'interrupted', cancelRequested: true }),
        ]);
      } finally {
        await app.close();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
