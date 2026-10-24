import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
test('users edit both template roles, preview placeholders, generate with actual values and restore each default', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-template-ui-')),
    requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: '女孩走进发光的森林。' } }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const db = openDatabase(join(data, 'studio.sqlite')),
    projects = new ProjectService(db),
    settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} }),
    p = projects.create({ name: '模板测试项目' }),
    v = projects.createVideo({ projectId: p.id, title: '森林之门', brief: '女孩走进森林。' });
  settings.saveProvider({
    name: '测试',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', model: 'mock', name: 'mock', timeoutMs: 10000 }],
  });
  db.put('video', v.id, { ...v, stageStates: { brief: 'confirmed' } }, v.revision);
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
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '分镜制作与通用工具', exact: true }).click();
    await expect(page.getByLabel('LLM 环节').locator('option')).toHaveCount(4);
    await expect(page.getByLabel('LLM 环节').locator('option[value=translate]')).toHaveCount(0);
    await expect(page.getByLabel('LLM 环节').locator('option[value=workflowBinding]')).toHaveCount(
      0,
    );
    await expect(page.getByLabel('LLM 环节').locator('option[value=plan]')).toHaveText(
      '生成方案 · 规划',
    );
    await expect(page.getByLabel('LLM 环节').locator('option[value=promptGeneration]')).toHaveCount(
      0,
    );
    await page
      .getByLabel('系统提示词模板')
      .fill('你是{{project_name}}的编剧。{{output_requirements}}');
    const task = '根据创意「{{brief}}」，为{{video_title}}写{{target_seconds}}秒的脚本。';
    await page.getByLabel('任务提示词模板').fill(task);
    await page.setViewportSize({ width: 1672, height: 1100 });
    await page.screenshot({ path: 'docs/verification/screenshots/prompt-template-settings.png' });
    await page.getByRole('button', { name: '示例预览', exact: true }).click();
    await expect(page.getByLabel('示例任务提示词')).toHaveValue(/一个女孩推开木门/);
    await page.getByRole('button', { name: '关闭提示词示例预览' }).click();
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await expect(
      page.getByText('模板已保存，将用于后续该环节的 LLM 请求。', { exact: true }),
    ).toBeVisible();
    await page.getByLabel('LLM 环节').selectOption('storyboard');
    await expect(page.getByLabel('任务提示词模板')).toHaveValue('{{context_json}}');
    await page.getByLabel('LLM 环节').selectOption('script');
    await expect(page.getByLabel('任务提示词模板')).toHaveValue(task);
    await page.getByRole('button', { name: '故事脚本', exact: true }).click();
    await page.getByRole('button', { name: 'LLM 生成', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '故事脚本', exact: true })).toHaveValue(
      '女孩走进发光的森林。',
    );
    await expect(page.getByRole('button', { name: 'LLM 生成', exact: true })).toBeEnabled();
    expect(requests[0].messages[0].content).toContain('你是模板测试项目的编剧。');
    expect(requests[0].messages[1].content).toBe(
      '根据创意「女孩走进森林。」，为森林之门写25秒的脚本。',
    );
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '分镜制作与通用工具', exact: true }).click();
    await page.getByRole('button', { name: '恢复默认系统提示词', exact: true }).click();
    await expect(page.getByLabel('任务提示词模板')).toHaveValue(task);
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await page.getByRole('button', { name: '恢复默认任务提示词', exact: true }).click();
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await expect(page.getByText('默认模板', { exact: true })).toBeVisible();
    expect(requests).toHaveLength(1);
    await page.getByRole('button', { name: '故事脚本', exact: true }).click();
    await page.getByRole('button', { name: 'LLM 生成', exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1].messages[0].content).toContain('你是视频制作策划');
    expect(JSON.parse(requests[1].messages[1].content).creative).toBe('女孩走进森林。');
    await expect(page.getByRole('button', { name: 'LLM 生成', exact: true })).toBeEnabled();
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
