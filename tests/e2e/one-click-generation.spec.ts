import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { Segment } from '../../src/shared/domain';
import { seedStoryboard } from './helpers/storyboard';

test('一键生成：已有提示词的段落直接提交，没有的先写提示词再提交；停止后剩余段落不再编写', async () => {
  test.setTimeout(120000);
  // 模拟模型：第一次请求立即写好提示词，第二次一直不返回，留给测试点“停止”。
  const hanging: ServerResponse[] = [];
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      requests += 1;
      if (requests > 1) {
        hanging.push(response);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'c',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({ zh: '模型写的提示词', en: 'Prompt written by model' }),
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const data = mkdtempSync(join(tmpdir(), 'mk-one-click-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: '项目' });
  const video = projects.createVideo({ projectId: project.id, title: '视频' });
  // 视频服务地址不可达：任务停在排队状态，测试只核对提交了哪些段落。
  const service = db.put('comfy_service', randomUUID(), {
    name: 'test',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  }).data;
  const workflow = db.put('workflow', randomUUID(), {
    name: '文字工作流',
    serviceId: service.id,
    outputType: 'video',
    enabled: true,
    modes: ['T2VA'],
    template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 10,
    maxReferences: 4,
    durationOptions: [],
  }).data;
  db.put('project', project.id, { ...project, videoWorkflowId: workflow.id }, project.revision);
  db.put(
    'video',
    video.id,
    {
      ...video,
      stageStates: {
        brief: 'confirmed',
        script: 'confirmed',
        storyboard: 'confirmed',
        assets: 'confirmed',
        plan: 'pending_confirmation',
      },
    },
    video.revision,
  );
  new SettingsService(db, data, { get: () => '', set: () => {} }).saveProvider({
    name: 'mock',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 60000 }],
  });
  const assets = new AssetService(db, join(data, 'media'));
  seedStoryboard(db, projects, assets, video.id, [
    {
      title: '已写好',
      description: '开门',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '开门' }],
    },
    {
      title: '待写一',
      description: '进门',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '进门' }],
    },
    {
      title: '待写二',
      description: '关门',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '关门' }],
    },
  ]);
  new StoryboardService(db, projects, assets, {} as any, {} as any, {} as any).get({
    videoId: video.id,
  });
  const [written] = projects.workspace(video.id).segments as Segment[];
  db.put(
    'segment',
    written.id,
    {
      ...written,
      generationMode: 'T2VA',
      promptsForMode: 'T2VA',
      prompts: { zh: '开门', en: 'open the door', submitLanguage: 'zh', syncState: 'synced' },
    },
    written.revision,
  );
  db.close();

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await page.getByRole('button', { name: '一键生成 3 段', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '本次视频生成', exact: true });
    await expect(dialog.getByText('其中 2 段还没有提示词')).toBeVisible();
    await dialog.getByRole('button', { name: '确认生成', exact: true }).click();

    // 已写好的一段先提交；第一段待写的写好后立即提交；第二段卡在编写中。
    const submittedTitles = async () => {
      const result = await page.evaluate(
        (id) => window.studio.videos.get({ videoId: id }),
        video.id,
      );
      if (!result.ok) return [];
      return result.value.jobs
        .map((job) => result.value.segments.find((segment) => segment.id === job.segmentId)!.title)
        .sort();
    };
    await expect.poll(submittedTitles).toEqual(['已写好', '待写一']);
    const stop = page.getByRole('button', { name: '写提示词 2/2 · 停止', exact: true });
    await expect(stop).toBeVisible();

    await stop.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.getByText('已提交 2 段；其余段落已停止。')).toBeVisible();
    await expect(page.getByRole('button', { name: '一键生成 1 段', exact: true })).toBeEnabled();

    const final = await page.evaluate((id) => window.studio.videos.get({ videoId: id }), video.id);
    expect(final.ok).toBe(true);
    if (!final.ok) return;
    const byTitle = Object.fromEntries(final.value.segments.map((item) => [item.title, item]));
    expect(byTitle['待写一'].prompts.zh).toBe('模型写的提示词');
    expect(byTitle['待写二'].prompts.zh).toBe('');
    expect(await submittedTitles()).toEqual(['已写好', '待写一']);
  } finally {
    for (const response of hanging) response.destroy();
    server.close();
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
