import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
test('H3 settings provide five independent templates and current segment uses its selected template', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-h3-ui-')),
    requests: any[] = [],
    native =
      'integrated_multimodal_description: [Shot 1] Open the door.\noverall_soundscape: Birdsong.\nnon_diegetic_music: N/A';
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: native } }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} }),
    p = ps.create({ name: 'H3项目' }),
    v = ps.createVideo({ projectId: p.id, title: '门', brief: '推门' }),
    s = ps.workspace(v.id).segments[0];
  settings.saveProvider({
    name: 'mock',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
  });
  db.put('video', v.id, { ...v, stageStates: { assets: 'confirmed' } }, v.revision);
  db.put(
    'segment',
    s.id,
    { ...s, generationMode: 'T2VA', description: '手工镜头描述', plannedSeconds: 5 },
    s.revision,
  );
  db.put(
    'stage',
    'script',
    { videoId: v.id, stage: 'script', content: '真实脚本上下文示例', status: 'confirmed' },
    0,
    v.id,
  );
  db.put(
    'stage',
    'storyboard',
    {
      videoId: v.id,
      stage: 'storyboard',
      content: [{ title: '门', description: '真实分镜上下文示例', seconds: 5 }],
      status: 'confirmed',
    },
    0,
    v.id,
  );
  db.put(
    'stage',
    'plan',
    { videoId: v.id, stage: 'plan', content: [], status: 'pending_confirmation' },
    0,
    v.id,
  );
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
    await page.setViewportSize({ width: 1672, height: 1100 });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: 'H3 现有模板', exact: true }).click();
    await expect(page.getByLabel('H3 生成类型').locator('option')).toHaveCount(5);
    await page.getByLabel('系统提示词模板').fill('custom T2VA {{project_name}}');
    await page
      .getByLabel('任务提示词模板')
      .fill(
        '{{shot_description}} / {{segment_seconds_fixed}} / {{generation_mode}}\n{{context_json}}',
      );
    await page.screenshot({ path: 'docs/verification/screenshots/h3-template-settings.png' });
    await page.getByRole('button', { name: '示例预览', exact: true }).click();
    await expect(page.getByLabel('示例任务提示词')).toHaveValue(/5.00 \/ T2VA/);
    await page.getByRole('button', { name: '关闭提示词示例预览' }).click();
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await expect(
      page.getByText('模板已保存，将用于后续该环节的 LLM 请求。', { exact: true }),
    ).toBeVisible();
    await page.getByLabel('H3 生成类型').selectOption('h3:I2VA');
    await expect(page.getByLabel('系统提示词模板')).toHaveValue(/I2VA/);
    await page.getByLabel('系统提示词模板').fill('custom I2VA');
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await expect(
      page.getByText('模板已保存，将用于后续该环节的 LLM 请求。', { exact: true }),
    ).toBeVisible();
    await page.getByLabel('H3 生成类型').selectOption('h3:T2VA');
    await expect(page.getByLabel('系统提示词模板')).toHaveValue('custom T2VA {{project_name}}');
    await page.getByLabel('系统提示词模板').fill('unsaved');
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: '分镜制作与通用工具', exact: true }).click();
    await expect(page.getByLabel('H3 生成类型')).toBeVisible();
    await page.getByLabel('系统提示词模板').fill('custom T2VA {{project_name}}');
    await page.getByRole('button', { name: '分镜制作与通用工具', exact: true }).click();
    await expect(page.getByLabel('LLM 环节').locator('option')).toHaveCount(4);
    await page.getByRole('button', { name: '生成方案', exact: true }).click();
    await page.getByRole('button', { name: '编写当前提示词', exact: true }).click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue(native);
    await expect(page.getByLabel('最终提示词 · 中文')).toHaveValue('');
    expect(requests[0].messages[0]).toEqual({ role: 'system', content: 'custom T2VA H3项目' });
    expect(requests[0].messages[1].role).toBe('user');
    expect(requests[0].messages[1].content.split('\n')[0]).toBe('手工镜头描述 / 5.00 / T2VA');
    expect(requests[0].messages).toHaveLength(2);
    const taskData = JSON.parse(requests[0].messages[1].content.split('\n')[1]);
    expect(taskData.segment.description).toBe('手工镜头描述');
    expect(taskData.segment.seconds).toBe(5);
    expect(taskData.scope).toBe('current_segment_only');
    expect(taskData.input_manifest).toEqual({
      imageCount: 0,
      images: [],
      firstFrame: null,
      lastFrame: null,
    });
    expect(taskData.mode_requirements).toContain('无参考图');
    expect(taskData.script).toBe('真实脚本上下文示例');
    expect(taskData.storyboard[0].description).toBe('真实分镜上下文示例');
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'LLM 请求日志' })).toBeVisible();
    await expect(page.getByText(/h3:T2VA.*版本 1.*自定义/)).toBeVisible();
    const logged = JSON.parse(await page.getByLabel('实际请求 JSON').inputValue());
    expect(logged.messages).toEqual(requests[0].messages);
    await expect(page.getByLabel('实际返回内容')).toHaveValue(/integrated_multimodal_description/);
    await expect(page.getByRole('button', { name: '复制英文提示词', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '关闭LLM 请求日志' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: 'H3 现有模板', exact: true }).click();
    await page.getByRole('button', { name: '恢复本类型默认', exact: true }).click();
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await expect(page.getByText('默认模板', { exact: true })).toBeVisible();
    await page.getByLabel('H3 生成类型').selectOption('h3:I2VA');
    await expect(page.getByLabel('系统提示词模板')).toHaveValue('custom I2VA');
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
