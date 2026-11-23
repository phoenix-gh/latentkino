import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { launchDesktop, closeDesktop } from './helpers/desktop';

async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('无法分配测试端口');
  return address.port;
}

test('agent drafts fill the image page on open and the video page while it is open', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-agent-drafts-'));
  const port = await freePort();
  process.env.MK_STUDIO_MCP_PORT = String(port);
  const app = await launchDesktop(directory);
  const client = new Client({ name: 'e2e-agent', version: '1.0.0' });
  try {
    const page = await app.firstWindow();
    const { token } = JSON.parse(readFileSync(join(directory, 'mcp.json'), 'utf8'));
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );

    // 图片页未打开时推送，打开页面后填入。
    const imageResult = await client.callTool({
      name: 'toolbox_apply_draft',
      arguments: { kind: 'image', prompt: '雨夜霓虹街头，女主角回眸', aspectRatio: '9:16' },
    });
    expect(imageResult.isError).toBeFalsy();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(page.getByLabel('图片提示词', { exact: true })).toHaveValue(
      '雨夜霓虹街头，女主角回眸',
    );
    await expect(page.getByRole('combobox', { name: '图片比例' })).toContainText('9:16');
    await expect(page.getByText('已填入外部 agent 提供的提示词，请检查后生成。')).toBeVisible();

    // 视频页打开期间推送，立即填入提示词和镜头。
    await page.locator('.sidebar').getByRole('button', { name: '视频生成', exact: true }).click();
    await expect(page.getByLabel('视频提示词', { exact: true })).toBeVisible();
    const videoResult = await client.callTool({
      name: 'toolbox_apply_draft',
      arguments: {
        kind: 'video',
        mode: 'T2VA',
        prompt: '女主在雨夜街头停下脚步',
        shots: [
          { start: 0, end: 2, text: '远景，女主走进画面' },
          { start: 2, end: 6, text: '近景，女主回头' },
        ],
      },
    });
    expect(videoResult.isError).toBeFalsy();
    await expect(page.getByLabel('视频提示词', { exact: true })).toContainText(
      '女主在雨夜街头停下脚步',
    );
    await expect(page.locator('.h3-shot-row')).toHaveCount(2);
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('6');

    // 参数不合法时返回错误，不修改页面。
    const invalid = await client.callTool({
      name: 'toolbox_apply_draft',
      arguments: { kind: 'video', mode: 'T2VA', prompt: '参考 <Picture 1>' },
    });
    expect(invalid.isError).toBe(true);
    await expect(page.locator('.h3-shot-row')).toHaveCount(2);
  } finally {
    delete process.env.MK_STUDIO_MCP_PORT;
    await client.close().catch(() => {});
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
