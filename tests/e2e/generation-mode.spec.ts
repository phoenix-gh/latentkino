import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('project has no generation mode and each storyboard segment generates with a compatible workflow', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-mode-ui-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: '项目' }),
    v = ps.createVideo({ projectId: p.id, title: '视频' }),
    segment = ps.workspace(v.id).segments[0],
    service = db.put('comfy_service', randomUUID(), {
      name: 'test',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    }).data;
  const remoteService = db.put('comfy_service', randomUUID(), {
    name: '远程 B',
    baseUrl: 'http://127.0.0.1:2',
    headers: [],
    enabled: true,
  }).data;
  const create = (name: string, mode: string) =>
    db.put('workflow', randomUUID(), {
      name,
      serviceId: mode === 'I2VA' ? remoteService.id : service.id,
      outputType: 'video',
      enabled: true,
      modes: [mode],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 10,
      maxReferences: 4,
      durationOptions: [],
    }).data;
  const text = create('文字工作流', 'T2VA'),
    image = create('首帧工作流', 'I2VA');
  db.put('project', p.id, { ...p, mode: 'Reference', videoWorkflowId: text.id }, p.revision);
  db.put(
    'video',
    v.id,
    {
      ...v,
      stageStates: {
        brief: 'confirmed',
        script: 'confirmed',
        storyboard: 'confirmed',
        assets: 'confirmed',
        plan: 'pending_confirmation',
      },
    },
    v.revision,
  );
  db.put(
    'segment',
    segment.id,
    {
      ...segment,
      description: '开门',
      plannedSeconds: 5,
      prompts: { zh: '开门', en: 'open the door', submitLanguage: 'en', syncState: 'synced' },
    },
    segment.revision,
  );
  db.put(
    'stage',
    randomUUID(),
    { videoId: v.id, stage: 'plan', content: [], status: 'pending_confirmation' },
    0,
    v.id,
  );
  const other = ps.newSegment(v.id, 1, '另一段未核对', 5, '另一段');
  db.put(
    'segment',
    other.id,
    {
      ...other,
      generationMode: 'I2VA',
      promptsForMode: 'T2VA',
      description: '另一段',
      prompts: { zh: '旧提示词', en: 'Old prompt', submitLanguage: 'en', syncState: 'outdated' },
    },
    other.revision,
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
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.getByRole('button', { name: '项目设置', exact: true }).first().click();
    await expect(page.getByLabel('生成方式', { exact: true })).toHaveCount(0);
    // 旧版直接规划的段落自动挂接为分镜段，在“分镜与生成”中逐段生成。
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '生成设置', exact: true }).click();
    await expect(page.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
      'data-value',
      `workflow:${text.id}`,
    );
    await selectOption(page.getByLabel('本次执行位置', { exact: true }), remoteService.id);
    await page.getByRole('button', { name: '保存视频设置', exact: true }).click();
    await page.getByRole('button', { name: '关闭视频设置', exact: true }).click();
    await page.getByRole('tab', { name: /^中文/ }).click();
    await expect(page.getByRole('button', { name: '设为提交' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /^中文/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: '中文', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '生成本段', exact: true }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect
      .poll(async () => {
        const r = await page.evaluate((id) => window.studio.videos.get({ videoId: id }), v.id);
        return r.ok
          ? r.value.jobs.map((job) => [job.segmentId, job.snapshot.serviceId, job.snapshot.prompt])
          : [];
      })
      .toEqual([[segment.id, remoteService.id, '开门']]);

    // 第二段仍是首帧生视频但没有分镜图：方式与提示词的问题都直接显示，不能生成。
    await page.getByRole('button', { name: '编辑分镜 2：另一段未核对', exact: true }).click();
    await expect(page.getByRole('radio', { name: '首帧生视频', exact: true })).toBeChecked();
    await expect(page.getByText('首帧生视频需要先采用一张分镜图。')).toBeVisible();
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '生成设置', exact: true }).click();
    await expect(page.getByLabel('当前分镜视频方案', { exact: true })).toHaveAttribute(
      'data-value',
      `workflow:${image.id}`,
    );
    await page.getByRole('button', { name: '关闭视频设置', exact: true }).click();
    await expect(page.getByLabel('生成方式已改变，请重新编写或核对最终提示词。')).toBeVisible();
    await expect(page.getByLabel('当前生成类型需要选择图片素材。')).toBeVisible();
    await expect(page.getByRole('button', { name: '生成本段', exact: true })).toBeDisabled();

    // 批量生成同样按段校验，存在问题时不能提交。
    await page.getByRole('button', { name: /^生成 \d+ 个待生成段$/ }).click();
    const batchDialog = page.getByRole('dialog', { name: '本次视频生成', exact: true });
    await expect(batchDialog.getByRole('button', { name: '确认生成', exact: true })).toBeDisabled();
    await batchDialog.getByRole('button', { name: '取消', exact: true }).click();

    // 改为文生视频后可以生成，方式保存在分镜段上。
    await page.getByRole('radio', { name: '文生视频', exact: true }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.locator('.workbench-heading p')).toContainText('已保存');
    await page.reload();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await page.getByRole('button', { name: '编辑分镜 2：另一段未核对', exact: true }).click();
    await expect(page.getByRole('radio', { name: '文生视频', exact: true })).toBeChecked();
    await expect(page.getByRole('button', { name: '生成本段', exact: true })).toBeEnabled();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
