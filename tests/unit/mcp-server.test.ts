import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MCP_CONNECTION_FILE,
  prepareMcpConnection,
  resetMcpToken,
  startMcpServer,
  type StudioMcpServer,
} from '../../src/main/mcp-server';
import type { StudioToolDependencies } from '../../src/main/mcp-tools';

const TOKEN = 'a'.repeat(64);
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const action of cleanup.splice(0)) await action();
});

/** 先占用再释放一个系统分配的端口，服务需要事先知道端口才能校验 Host 头。 */
async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('无法分配测试端口');
  return address.port;
}

async function startServer(tools: StudioToolDependencies) {
  const port = await freePort();
  const server: StudioMcpServer = await startMcpServer({
    port,
    token: TOKEN,
    version: 'test',
    tools,
  });
  cleanup.push(() => server.close());
  return { port, server };
}

async function connectClient(url: string, token = TOKEN) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  cleanup.push(() => client.close());
  return client;
}

/** 用原始 HTTP 请求检查鉴权和 Host 校验，SDK 客户端会自动带上正确的 Host。 */
function rawPost(port: number, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
    request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  });
}

test('rejects requests without the token or from an unexpected host', async () => {
  const { port } = await startServer({
    callStudio: async () => ({ ok: true, value: {} }),
    loadPreview: async () => undefined,
  });
  const json = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  expect(await rawPost(port, json)).toBe(401);
  expect(await rawPost(port, { ...json, Authorization: 'Bearer wrong' })).toBe(401);
  expect(
    await rawPost(port, { ...json, Authorization: `Bearer ${TOKEN}`, Host: 'evil.example' }),
  ).toBe(403);
});

test('lists toolbox tools and forwards calls to the studio router', async () => {
  const calls: { method: string; input: unknown }[] = [];
  const { server } = await startServer({
    callStudio: async (method, input) => {
      calls.push({ method, input });
      return { ok: true, value: { target: 'T2VA', h3Format: 'fixture' } };
    },
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    'adopt_asset_version',
    'adopt_cover',
    'adopt_segment_video',
    'cancel_render',
    'create_asset',
    'create_project',
    'create_scheme',
    'create_video',
    'delete_project',
    'delete_video',
    'design_platform_cover',
    'export_subtitles',
    'generate_cover_image',
    'generate_subtitles',
    'generate_video_script',
    'get_asset',
    'get_edit_timeline',
    'get_project',
    'get_publish_package',
    'get_scheme',
    'get_script_generation_status',
    'get_segment_video_job',
    'get_template',
    'get_usage_guide',
    'get_video_context',
    'get_video_storyboard',
    'import_asset_audio',
    'import_asset_image',
    'import_edit_media',
    'list_asset_compositions',
    'list_assets',
    'list_projects',
    'list_prompt_fragments',
    'list_schemes',
    'list_videos',
    'manage_edit_audio',
    'manage_edit_variants',
    'preview_template',
    'remove_edit_graphic',
    'render_video',
    'save_asset_draft',
    'save_edit_graphic',
    'save_prompt_fragment',
    'save_segment_video_prompt',
    'save_storyboard_shot',
    'save_template',
    'save_video_script',
    'set_edit_transition',
    'share_asset',
    'submit_segment_video',
    'toolbox_apply_draft',
    'toolbox_capabilities',
    'toolbox_generate_music',
    'toolbox_history',
    'toolbox_import_reference',
    'toolbox_manage_music_history',
    'toolbox_prompt_guide',
    'update_character_profile',
    'update_edit_settings',
    'update_project',
    'update_scheme_info',
    'update_video',
    'write_publish_texts',
  ]);
  // 只读工具标注为只读，便于 agent 决定是否需要用户确认。
  const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
  expect(readOnly).toContain('get_project');
  expect(readOnly).toContain('get_template');
  expect(readOnly).toContain('get_asset');
  expect(readOnly).toContain('get_video_storyboard');
  expect(readOnly).toContain('get_segment_video_job');
  expect(readOnly).toContain('get_edit_timeline');
  expect(readOnly).toContain('get_publish_package');
  expect(readOnly).not.toContain('render_video');
  expect(readOnly).not.toContain('update_edit_settings');
  expect(readOnly).not.toContain('save_edit_graphic');
  expect(readOnly).not.toContain('remove_edit_graphic');
  expect(readOnly).not.toContain('set_edit_transition');
  expect(readOnly).not.toContain('manage_edit_audio');
  expect(readOnly).not.toContain('generate_subtitles');
  expect(readOnly).not.toContain('design_platform_cover');
  expect(readOnly).not.toContain('generate_cover_image');
  expect(readOnly).not.toContain('adopt_cover');
  expect(readOnly).not.toContain('adopt_asset_version');
  expect(readOnly).not.toContain('import_asset_audio');
  expect(readOnly).not.toContain('adopt_segment_video');
  expect(readOnly).not.toContain('write_publish_texts');
  expect(tools.find((tool) => tool.name === 'delete_project')?.annotations?.destructiveHint).toBe(
    true,
  );
  expect(tools.find((tool) => tool.name === 'delete_video')?.annotations?.destructiveHint).toBe(
    true,
  );
  expect(
    tools.find((tool) => tool.name === 'manage_edit_audio')?.annotations?.destructiveHint,
  ).toBe(true);
  expect(tools.find((tool) => tool.name === 'submit_segment_video')?.annotations).toMatchObject({
    readOnlyHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });
  expect(readOnly).not.toContain('save_template');
  expect(readOnly).not.toContain('save_asset_draft');
  const result = await client.callTool({
    name: 'toolbox_prompt_guide',
    arguments: { target: 'T2VA' },
  });
  expect(calls).toEqual([{ method: 'agent.toolboxPromptGuide', input: { target: 'T2VA' } }]);
  expect(result.content).toEqual([
    { type: 'text', text: JSON.stringify({ target: 'T2VA', h3Format: 'fixture' }, null, 2) },
  ]);
});

test('a new client can discover and read the application guide without opening a project', async () => {
  const { server } = await startServer({
    callStudio: async () => {
      throw new Error('应用指南应独立于项目数据');
    },
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  expect(client.getInstructions()).toContain('get_usage_guide');
  const { tools } = await client.listTools();
  const guide = tools.find((tool) => tool.name === 'get_usage_guide');
  expect(guide?.annotations?.readOnlyHint).toBe(true);
  const result = await client.callTool({ name: 'get_usage_guide' });
  expect(result.isError).toBeFalsy();
  expect(result.content).toEqual([
    { type: 'text', text: expect.stringContaining('{{output_requirements}}') },
  ]);
});

test('apply draft keeps only the fields of the target page and requires a video mode', async () => {
  const calls: { method: string; input: any }[] = [];
  const { server } = await startServer({
    callStudio: async (method, input) => {
      calls.push({ method, input });
      return { ok: true, value: { kind: 'image', fields: ['prompt', 'aspectRatio'] } };
    },
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  const missingMode = await client.callTool({
    name: 'toolbox_apply_draft',
    arguments: { kind: 'video', prompt: '海边奔跑' },
  });
  expect(missingMode.isError).toBe(true);
  expect(calls).toHaveLength(0);
  const applied = await client.callTool({
    name: 'toolbox_apply_draft',
    arguments: { kind: 'image', prompt: '海边', aspectRatio: '9:16', seconds: 5, mode: 'T2VA' },
  });
  expect(calls).toEqual([
    {
      method: 'agent.applyToolboxDraft',
      input: { kind: 'image', draft: { prompt: '海边', aspectRatio: '9:16' } },
    },
  ]);
  expect((applied.content as { text: string }[])[0].text).toContain('工具箱 → 图片生成');
});

test('import reference forwards to the toolbox importer with the tool kind', async () => {
  const calls: { method: string; input: unknown }[] = [];
  const { server } = await startServer({
    callStudio: async (method, input) => {
      calls.push({ method, input });
      return { ok: true, value: [] };
    },
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  await client.callTool({
    name: 'toolbox_import_reference',
    arguments: { paths: ['D:\\素材\\首帧.png'], kind: 'image', tool: 'video' },
  });
  expect(calls).toEqual([
    {
      method: 'h3Tool.importMedia',
      input: { paths: ['D:\\素材\\首帧.png'], kind: 'image', toolKind: 'h3-video' },
    },
  ]);
});

test('offers workflow prompts that name the tools to use', async () => {
  const { server } = await startServer({
    callStudio: async () => ({ ok: true, value: {} }),
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  const { prompts } = await client.listPrompts();
  expect(prompts.map((prompt) => prompt.name).sort()).toEqual([
    'create_creative_scheme',
    'design_project_assets',
    'optimize_asset_prompt',
    'optimize_image_prompt',
    'optimize_video_prompt',
  ]);
  const prompt = await client.getPrompt({
    name: 'create_creative_scheme',
    arguments: { theme: '竖屏都市情感短剧' },
  });
  const text = (prompt.messages[0].content as { text: string }).text;
  expect(text).toContain('竖屏都市情感短剧');
  expect(text).toContain('create_scheme');
  expect(text).toContain('save_template');
});

test('get_asset attaches preview images and strips internal previewFiles from JSON', async () => {
  const { server } = await startServer({
    callStudio: async () => ({
      ok: true,
      value: {
        asset: { id: '00000000-0000-4000-8000-000000000001', name: '林晚' },
        previewFiles: [{ label: '已采纳版本 (v1)', fileId: 'file-1' }],
      },
    }),
    loadPreview: async (fileId) => ({
      data: Buffer.from(fileId).toString('base64'),
      mimeType: 'image/jpeg',
    }),
  });
  const client = await connectClient(server.url);
  const result = await client.callTool({
    name: 'get_asset',
    arguments: { assetId: '00000000-0000-4000-8000-000000000001' },
  });
  const content = result.content as { type: string; text?: string }[];
  expect(JSON.parse(content[0].text!)).not.toHaveProperty('previewFiles');
  expect(content.filter((item) => item.type === 'image')).toHaveLength(1);
});

test('requires a revision to submit video and preserves job metadata when the result file is missing', async () => {
  const videoId = '8d72989d-fa81-409a-81d7-553c5eb8a872';
  const jobId = '23e73706-9a2d-4561-b751-8d4adca3fb44';
  const calls: string[] = [];
  const job = {
    videoId,
    jobId,
    status: 'succeeded',
    results: [{ resultId: 'result', fileId: 'file' }],
  };
  const { server } = await startServer({
    callStudio: async (method) => {
      calls.push(method);
      if (method === 'agent.getSegmentVideoJob') return { ok: true, value: job };
      return { ok: false, error: { code: 'NOT_FOUND', message: '文件已移走' } };
    },
    loadPreview: async () => {
      throw Error('缺失文件不能预览');
    },
  });
  const client = await connectClient(server.url);
  const invalid = await client.callTool({
    name: 'submit_segment_video',
    arguments: { videoId, segmentId: jobId },
  });
  expect(invalid.isError).toBe(true);
  expect(calls).toEqual([]);
  const result = await client.callTool({
    name: 'get_segment_video_job',
    arguments: { videoId, jobId },
  });
  expect(result.isError).toBeFalsy();
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(job, null, 2) }]);
  expect(calls).toEqual(['agent.getSegmentVideoJob', '_files.resolve']);
});

test('reports studio errors as tool errors instead of protocol failures', async () => {
  const { server } = await startServer({
    callStudio: async () => ({
      ok: false,
      error: { code: 'H3_NOT_CONFIGURED', message: '尚未配置 H3 工作流。' },
    }),
    loadPreview: async () => undefined,
  });
  const client = await connectClient(server.url);
  const result = await client.callTool({ name: 'toolbox_capabilities', arguments: {} });
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([
    { type: 'text', text: 'H3_NOT_CONFIGURED：尚未配置 H3 工作流。' },
  ]);
});

test('history attaches at most six previews in result order', async () => {
  const items = Array.from({ length: 4 }, (_, index) => ({
    jobId: `job-${index}`,
    results: [
      { resultId: `result-${index}-a`, fileId: `file-${index}-a` },
      { resultId: `result-${index}-b`, fileId: `file-${index}-b` },
    ],
  }));
  const previewed: string[] = [];
  const { server } = await startServer({
    callStudio: async () => ({ ok: true, value: { total: 4, items } }),
    loadPreview: async (fileId) => {
      previewed.push(fileId);
      return { data: Buffer.from(fileId).toString('base64'), mimeType: 'image/jpeg' };
    },
  });
  const client = await connectClient(server.url);
  const result = await client.callTool({
    name: 'toolbox_history',
    arguments: { kind: 'image' },
  });
  const content = result.content as { type: string }[];
  expect(previewed).toEqual([
    'file-0-a',
    'file-0-b',
    'file-1-a',
    'file-1-b',
    'file-2-a',
    'file-2-b',
  ]);
  expect(content.filter((item) => item.type === 'image')).toHaveLength(6);
});

test('keeps the saved token and updates the url when the port changes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-mcp-connection-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const first = prepareMcpConnection(directory, 47821);
  const second = prepareMcpConnection(directory, 47822);
  expect(first.token).toMatch(/^[0-9a-f]{64}$/);
  expect(second).toEqual({ url: 'http://127.0.0.1:47822/mcp', token: first.token });
  const saved = JSON.parse(readFileSync(join(directory, MCP_CONNECTION_FILE), 'utf8'));
  expect(saved).toEqual(second);
  const reset = resetMcpToken(directory, 47822);
  expect(reset.token).toMatch(/^[0-9a-f]{64}$/);
  expect(reset.token).not.toBe(first.token);
  expect(prepareMcpConnection(directory, 47822).token).toBe(reset.token);
});

test('switching the token rejects the old one immediately', async () => {
  const { port, server } = await startServer({
    callStudio: async () => ({ ok: true, value: {} }),
    loadPreview: async () => undefined,
  });
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const nextToken = 'b'.repeat(64);
  server.setToken(nextToken);
  expect(await rawPost(port, { ...headers, Authorization: `Bearer ${TOKEN}` })).toBe(401);
  expect(await rawPost(port, { ...headers, Authorization: `Bearer ${nextToken}` })).toBe(200);
});

test('save_edit_graphic skips offscreen canvas rendering when needsRender is false', async () => {
  const calls: { method: string; input: unknown }[] = [];
  let renderCount = 0;
  const videoId = '11111111-1111-4111-8111-111111111111';
  const { server } = await startServer({
    callStudio: async (method, input) => {
      calls.push({ method, input });
      if (method === 'agent.prepareEditGraphic') {
        return { ok: true, value: { needsRender: false } };
      }
      return { ok: true, value: { videoId, revision: 2, graphic: { id: 'g1', template: 'card' } } };
    },
    loadPreview: async () => undefined,
    renderGraphicCanvas: async () => {
      renderCount += 1;
      return 'data:image/png;base64,AA==';
    },
  });
  const client = await connectClient(server.url);
  const result = await client.callTool({
    name: 'save_edit_graphic',
    arguments: {
      videoId,
      template: 'card',
      lines: [{ text: 'Hello' }],
      background: '#1E293B',
    },
  });
  expect(result.isError).toBeFalsy();
  expect(renderCount).toBe(0);
  expect(calls.map((call) => call.method)).toEqual([
    'agent.prepareEditGraphic',
    'agent.saveEditGraphic',
  ]);
});

test('save_edit_graphic renders motion graphics, attaches preview frames, and cleans up temp files', async () => {
  const calls: { method: string; input: any }[] = [];
  let cleanedUp = false;
  const videoId = '11111111-1111-4111-8111-111111111111';
  const { server } = await startServer({
    callStudio: async (method, input) => {
      calls.push({ method, input });
      if (method === 'agent.prepareEditGraphic') {
        return {
          ok: true,
          value: {
            needsRender: true,
            renderKind: 'motion',
            motion: {
              name: 'Wipe',
              width: 640,
              height: 360,
              fps: 30,
              script: 'window.renderFrame = () => {};',
            },
            durationSeconds: 0.8,
          },
        };
      }
      return {
        ok: true,
        value: { videoId, revision: 3, graphic: { id: 'm1', template: 'image' } },
      };
    },
    loadPreview: async () => undefined,
    renderGraphicMotion: async () => ({
      videoPath: 'C:/tmp/fake.webm',
      posterDataUrl: 'data:image/png;base64,AA==',
      previewFrames: [
        { label: '15%', timeSeconds: 0.12, dataUrl: 'data:image/png;base64,MQ==' },
        { label: '50%', timeSeconds: 0.4, dataUrl: 'data:image/png;base64,Mg==' },
      ],
      cleanup: async () => {
        cleanedUp = true;
      },
    }),
  });
  const client = await connectClient(server.url);
  const result = await client.callTool({
    name: 'save_edit_graphic',
    arguments: {
      videoId,
      motion: {
        name: 'Wipe',
        width: 640,
        height: 360,
        script: 'window.renderFrame = () => {};',
      },
    },
  });
  expect(result.isError).toBeFalsy();
  expect(cleanedUp).toBe(true);
  expect(calls[1]).toMatchObject({
    method: 'agent.saveEditGraphic',
    input: {
      motionVideoPath: 'C:/tmp/fake.webm',
      posterDataUrl: 'data:image/png;base64,AA==',
    },
  });
  const content = result.content as { type: string; mimeType?: string }[];
  expect(content.filter((item) => item.type === 'image')).toHaveLength(2);
});
