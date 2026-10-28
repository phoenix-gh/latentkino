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

test('customizing the MiniMax H3 writing in settings is used by H3 workflows and can be reset', async ({}, testInfo) => {
  // 流程包含设置页编辑、切换视频与三次模型请求，后台窗口浮层动画需计入预算。
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-adapter-ui-'));
  const requests: any[] = [];
  const description = '女孩缓慢推开木门，门缝透出暖光。';
  const native =
    'integrated_multimodal_description: [Shot 1] Open the door.\noverall_soundscape: Birdsong.\nnon_diegetic_music: N/A';
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    // 第一次请求是“写中文描述”，之后都是最终提示词。
    const content = requests.length === 1 ? description : native;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} });
  const project = projects.create({ name: 'H3项目' });
  const video = projects.createVideo({ projectId: project.id, title: '门', brief: '推门' });
  const segment = projects.workspace(video.id).segments[0];
  settings.saveProvider({
    name: 'mock',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
  });
  // 视频工作流含 MiniMax H3 节点，提示词写法自动识别为 MiniMax H3。
  db.put('workflow', 'h3-workflow', {
    name: 'H3 视频',
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
    template: { '1': { class_type: 'MiniMaxH3TextToVideo', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 10,
    durationOptions: [],
    maxReferences: 4,
  });
  db.put('project', project.id, { ...project, videoWorkflowId: 'h3-workflow' }, project.revision);
  db.put('video', video.id, { ...video, stageStates: { assets: 'confirmed' } }, video.revision);
  db.put(
    'segment',
    segment.id,
    { ...segment, generationMode: 'T2VA', description: '手工镜头描述', plannedSeconds: 5 },
    segment.revision,
  );
  db.put(
    'stage',
    'plan',
    { videoId: video.id, stage: 'plan', content: [], status: 'pending_confirmation' },
    0,
    video.id,
  );
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const executablePath = process.env.MK_STUDIO_TEST_EXE;
  const app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    const consoleLogs: Promise<LlmLogEntry>[] = [];
    page.on('console', (message) => {
      if (!message.text().startsWith('[LLM] 完整日志')) return;
      const entryArgument = message.args()[1];
      if (entryArgument) consoleLogs.push(entryArgument.jsonValue() as Promise<LlmLogEntry>);
    });
    await page.setViewportSize({ width: 1672, height: 1100 });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    // 模板只有“默认 / 已修改”：直接编辑 MiniMax H3 写法的 T2VA 改写模板。
    const list = page.getByRole('navigation', { name: '提示词模板列表' });
    await list.getByRole('button', { name: 'T2VA', exact: true }).click();
    await expect(page.getByText('src/prompts/builtin/adapters/minimax-h3/T2VA.md')).toBeVisible();
    await page.getByLabel('系统提示词模板').fill('custom T2VA {{project_name}}');
    await page
      .getByLabel('任务提示词模板')
      .fill('{{source_description}} / {{segment_seconds_fixed}} / {{generation_mode}}');
    await page.screenshot({ path: testInfo.outputPath('prompt-templates.png') });

    // 未保存时切换分类需要确认；取消后保留草稿。
    await page.getByRole('button', { name: '提示词片段', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByLabel('系统提示词模板')).toHaveValue('custom T2VA {{project_name}}');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(list.getByRole('button', { name: /T2VA.*已修改/ })).toBeVisible();
    expect(requests).toHaveLength(0);

    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await expect(page.getByRole('heading', { name: '分镜与生成', exact: true })).toBeVisible();
    await expect(page.getByText('写法：MiniMax H3', { exact: true })).toBeVisible();

    // 编写连续完成两步：写中文描述，再按工作流对应的写法改写为最终提示词。
    await page.getByRole('button', { name: '编写最终提示词', exact: true }).click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue(native);
    await page.getByRole('button', { name: /中间描述/ }).click();
    await expect(page.getByLabel('中文描述', { exact: true })).toHaveValue(description);
    expect(requests[0].messages[0].content).toContain('只返回中文的本段视频描述正文');
    expect(requests[1].messages[0]).toEqual({ role: 'system', content: 'custom T2VA H3项目' });
    expect(requests[1].messages[1].content).toBe(`${description} / 5.00 / T2VA`);

    await expect
      .poll(
        async () =>
          (await Promise.all(consoleLogs)).filter((entry) => entry.status === 'succeeded').length,
      )
      .toBe(2);
    const adaptLog = (await Promise.all(consoleLogs)).find(
      (entry) => entry.status === 'succeeded' && entry.context.template?.key === 'adapter:rewrite',
    )!;
    expect(adaptLog.context.template).toMatchObject({
      customized: true,
      path: 'adapters/minimax-h3/T2VA.md',
      step: 'adapt',
    });

    // 重置即删除修改，恢复内置内容。
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await list.getByRole('button', { name: /T2VA/ }).click();
    await page.getByRole('button', { name: '重置', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.getByText('默认', { exact: true })).toBeVisible();
    await expect(page.getByLabel('系统提示词模板')).not.toHaveValue('custom T2VA {{project_name}}');
    await expect(list.getByRole('button', { name: /已修改/ })).toHaveCount(0);
  } finally {
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
