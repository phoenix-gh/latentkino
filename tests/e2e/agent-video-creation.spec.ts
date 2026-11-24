import { expect, test } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { createFrameFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

async function listen(server: Server) {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('无法分配测试端口');
  return address.port;
}

test('外部 agent 编辑打开的分镜、显式生成视频并取得成片与首帧', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-agent-video-'));
  const clip = readFileSync(await createFrameFixture({ directory, kind: 'cfr', audio: false }));
  let submissions = 0;
  const provider = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'POST') {
      submissions++;
      request.resume();
      response.end(JSON.stringify({ id: 'local-clip', status: 'queued' }));
    } else if (new URL(request.url!, 'http://localhost').pathname.endsWith('/content')) {
      response.setHeader('Content-Type', 'video/mp4');
      response.end(clip);
    } else {
      response.end(JSON.stringify({ id: 'local-clip', status: 'completed', progress: 100 }));
    }
  });
  const providerPort = await listen(provider);
  const db = openDatabase(join(directory, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({
    name: '隔离项目',
    defaultSpec: { aspectRatio: '16:9', width: 160, height: 90, fps: 24, targetSeconds: 1 },
  });
  const video = projects.createVideo({
    projectId: project.id,
    title: '测试视频',
    productionMode: 'free',
  });
  db.put('provider', 'test-provider', {
    name: '隔离视频模型',
    baseUrl: 'http://127.0.0.1:' + providerPort,
    enabled: true,
    headers: [],
    models: [
      {
        id: 'test-model',
        name: '测试模型',
        model: 'test',
        capabilities: ['video'],
        timeoutMs: 30000,
        videoOptions: { durationOptions: [1], sizes: ['160x90'] },
      },
    ],
  });
  projects.saveVideo({
    ...video,
    videoGeneration: {
      source: 'openai',
      modelRef: { providerId: 'test-provider', modelId: 'test-model' },
    },
  });
  db.close();
  const probe = createServer();
  const port = await listen(probe);
  await new Promise<void>((closed) => probe.close(() => closed()));
  const previousPort = process.env.MK_STUDIO_MCP_PORT;
  process.env.MK_STUDIO_MCP_PORT = String(port);
  const client = new Client({ name: 'video-creation-test', version: '1' });
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    app = await launchDesktop(directory);
    const page = await app.firstWindow();
    const connection = JSON.parse(readFileSync(join(directory, 'mcp.json'), 'utf8'));
    await client.connect(
      new StreamableHTTPClientTransport(new URL(connection.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
      }),
    );
    async function call(name: string, args: Record<string, unknown> = {}) {
      const reply = await client.callTool({ name, arguments: { videoId: video.id, ...args } });
      const blocks = reply.content as { type: string; text?: string; mimeType?: string }[];
      expect(reply.isError, blocks[0].text).toBeFalsy();
      return { value: JSON.parse(blocks[0].text!), blocks };
    }
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    const read = () => call('get_video_storyboard');
    const initial = (await read()).value;
    const first = (
      await call('save_storyboard_shot', {
        expectedRevision: initial.videoRevision,
        title: '海边',
        beats: [{ start: 0, end: 1, text: '浪花拍岸' }],
      })
    ).value;
    await page.getByRole('button', { name: '编辑分镜 1：海边' }).click();
    const title = page.getByLabel('分镜段名称');
    await title.fill('海边的本地草稿');
    await call('save_storyboard_shot', { expectedRevision: first.videoRevision, title: '山间' });
    await expect(page.getByRole('button', { name: '编辑分镜 2：山间' })).toBeVisible();
    await expect(title).toHaveValue('海边的本地草稿');
    const segment = (await read()).value.shots[0].segments[0];
    const saved = (
      await call('save_segment_video_prompt', {
        segmentId: segment.id,
        expectedRevision: segment.revision,
        language: 'en',
        prompt: 'Waves reach the shore.',
      })
    ).value;
    const prompt = page.getByLabel('最终提示词 · English');
    await expect(prompt).toHaveText('Waves reach the shore.');
    expect(submissions).toBe(0);
    const { jobId } = (
      await call('submit_segment_video', {
        segmentId: segment.id,
        expectedRevision: saved.revision,
      })
    ).value;
    const getJob = () => call('get_segment_video_job', { jobId, includePreview: false });
    await expect
      .poll(
        async () => {
          const job = (await getJob()).value;
          if (job.status === 'failed') throw Error(JSON.stringify(job.error));
          return job.status;
        },
        { timeout: 30000 },
      )
      .toBe('succeeded');
    const output = await call('get_segment_video_job', { jobId });
    expect(output.blocks[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(readFileSync(output.value.results[0].path)).toEqual(clip);
    expect(submissions).toBe(1);

    // 同一提示词被两边编辑时，桌面保存必须保留本地草稿和 agent 写入的正文。
    await prompt.locator('code').click();
    await prompt.press('End');
    await page.keyboard.insertText(' Local draft');
    const localDraft = 'Waves reach the shore. Local draft';
    await expect(prompt).toHaveText(localDraft);
    const latest = (await read()).value.shots[0].segments[0];
    await call('save_segment_video_prompt', {
      segmentId: latest.id,
      expectedRevision: latest.revision,
      language: 'en',
      prompt: 'Agent edit',
    });
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(
      page.getByText('本段提示词已在其他位置更新，请重新打开视频后核对。'),
    ).toBeVisible();
    await expect(prompt).toHaveText(localDraft);
    expect((await read()).value.shots[0].segments[0].prompts.en).toBe('Agent edit');
  } finally {
    if (previousPort === undefined) delete process.env.MK_STUDIO_MCP_PORT;
    else process.env.MK_STUDIO_MCP_PORT = previousPort;
    await client.close();
    await app?.close();
    provider.closeAllConnections();
    await new Promise<void>((closed) => provider.close(() => closed()));
    rmSync(directory, { recursive: true, force: true });
  }
});
