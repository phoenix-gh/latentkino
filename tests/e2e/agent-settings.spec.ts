import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { launchDesktop, closeDesktop } from './helpers/desktop';

/** 先占用再释放一个系统分配的端口，给这次启动的 MCP 服务使用。 */
async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('无法分配测试端口');
  return address.port;
}

async function listTools(url: string, token: string) {
  const client = new Client({ name: 'e2e-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  try {
    return (await client.listTools()).tools.map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

test('agent settings show the MCP token, copy setup snippets and reset the token', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-agent-settings-'));
  const port = await freePort();
  // launchDesktop 继承当前进程的环境变量；指定端口后测试环境也会启动 MCP 服务。
  process.env.MK_STUDIO_MCP_PORT = String(port);
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page
      .getByRole('tablist', { name: '设置分类' })
      .getByRole('tab', { name: '外部 Agent', exact: true })
      .click();
    const connection = page.getByRole('region', { name: 'MCP 连接' });
    await expect(connection.getByText('运行中', { exact: true })).toBeVisible();
    await expect(connection.getByRole('textbox', { name: '服务地址' })).toHaveValue(
      `http://127.0.0.1:${port}/mcp`,
    );

    // 令牌默认隐藏，显示后与用户数据目录中的 mcp.json 一致。
    const tokenInput = connection.getByRole('textbox', { name: '访问令牌' });
    await expect(tokenInput).not.toHaveValue(/[0-9a-f]{64}/);
    await connection.getByRole('button', { name: '显示令牌' }).click();
    const savedToken = () => JSON.parse(readFileSync(join(directory, 'mcp.json'), 'utf8')).token;
    const firstToken = savedToken();
    await expect(tokenInput).toHaveValue(firstToken);
    expect(await listTools(`http://127.0.0.1:${port}/mcp`, firstToken)).toContain(
      'toolbox_capabilities',
    );

    // 令牌显示时，配置片段中也是完整令牌；复制完成后给出浮动提示。
    const guide = page.getByRole('region', { name: '接入说明' });
    await guide.getByRole('tab', { name: 'Claude Code', exact: true }).click();
    await expect(guide.getByLabel('Claude Code命令')).toContainText(
      `--header "Authorization: Bearer ${firstToken}"`,
    );
    await guide.getByRole('button', { name: '复制命令', exact: true }).click();
    await expect(page.getByText('已复制Claude Code命令。')).toBeVisible();

    // 取消重置不改变令牌；确认后旧令牌立即失效。
    await connection.getByRole('button', { name: '重置令牌', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(tokenInput).toHaveValue(firstToken);
    await connection.getByRole('button', { name: '重置令牌', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '重置', exact: true }).click();
    await expect(tokenInput).not.toHaveValue(firstToken);
    const nextToken = savedToken();
    await expect(tokenInput).toHaveValue(nextToken);
    await expect(listTools(`http://127.0.0.1:${port}/mcp`, firstToken)).rejects.toThrow();
    expect(await listTools(`http://127.0.0.1:${port}/mcp`, nextToken)).toContain('toolbox_history');
  } finally {
    delete process.env.MK_STUDIO_MCP_PORT;
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
