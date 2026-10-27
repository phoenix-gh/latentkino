import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('project has no generation mode and segment mode persists and generation uses the compatible workflow', async () => {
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
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await expect(page.getByLabel('本次生成方式')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '引用素材', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '选择素材', exact: true })).toHaveCount(0);
    await expect(
      page
        .locator('.description-input-wrap')
        .getByRole('button', { name: '写中文描述', exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.top-actions').getByRole('button', { name: '写中文描述', exact: true }),
    ).toHaveCount(0);
    const placement = await page.locator('.description-input-wrap').evaluate((element) => {
      const box = element.querySelector('textarea')!.getBoundingClientRect(),
        button = element.querySelector('.description-input-actions')!.getBoundingClientRect();
      return { rightInside: button.right <= box.right, bottomInside: button.bottom <= box.bottom };
    });
    expect(placement).toEqual({ rightInside: true, bottomInside: true });
    await page.getByRole('button', { name: '确认并生成', exact: true }).click();
    const batchDialog = page.getByRole('dialog', { name: '本次视频生成', exact: true });
    await expect(batchDialog.getByLabel('T2VA 执行服务', { exact: true })).toHaveText('test');
    await expect(batchDialog.getByLabel('I2VA 执行服务', { exact: true })).toHaveText('远程 B');
    await selectOption(batchDialog.getByLabel('本次执行位置', { exact: true }), service.id);
    await expect(batchDialog.getByLabel('I2VA 执行服务', { exact: true })).toHaveText('test');
    await batchDialog.getByRole('button', { name: '取消', exact: true }).click();
    await selectOption(page.getByLabel('本次执行位置', { exact: true }), remoteService.id);
    await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await expect(
      page
        .getByRole('dialog', { name: '本次视频生成' })
        .getByLabel('本次执行位置', { exact: true }),
    ).toHaveAttribute('data-value', remoteService.id);
    await page.getByRole('button', { name: '确认生成', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '本次视频生成' })).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(
      await page.evaluate((id) => window.studio.videos.get({ videoId: id }), v.id),
    ).toMatchObject({
      ok: true,
      value: {
        jobs: [
          expect.objectContaining({
            segmentId: segment.id,
            snapshot: expect.objectContaining({ serviceId: remoteService.id }),
          }),
        ],
        video: { stageStates: { plan: 'pending_confirmation' } },
      },
    });
    await page.getByRole('button', { name: '关闭历史', exact: true }).click();
    await selectOption(page.getByLabel('当前段生成类型'), 'I2VA');
    await expect(page.getByRole('heading', { name: '引用素材', exact: true })).toBeVisible();
    await expect(page.getByRole('tooltip')).toBeHidden();
    await page.getByRole('button', { name: '查看提示词警示' }).hover();
    await expect(page.getByRole('tooltip')).toContainText('当前生成类型需要选择图片素材。');
    await expect(page.getByRole('tooltip')).toContainText('生成类型已改变');
    await expect(page.locator('.left-editor>.inline-error')).toHaveCount(0);
    await page.locator('.workbench-heading h1').hover();
    await expect(page.getByRole('tooltip')).toBeHidden();
    await page.getByRole('button', { name: '查看提示词警示' }).focus();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '本次视频生成' })).toBeVisible();
    await expect(page.getByLabel('本次生成方式')).toHaveAttribute('data-value', 'I2VA');
    await expect(page.getByLabel('本次生成方式')).toBeDisabled();
    await expect(page.getByRole('button', { name: '确认生成', exact: true })).toBeDisabled();
    await expect(page.getByLabel('本次视频工作流')).toHaveAttribute('data-value', image.id);
    await expect(page.getByLabel('本次视频工作流')).toContainText(image.name);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const current = await page.evaluate((id) => window.studio.videos.get({ videoId: id }), v.id);
    expect(current).toMatchObject({
      ok: true,
      value: {
        jobs: [expect.objectContaining({ segmentId: segment.id })],
        video: { stageStates: { plan: 'needs_update' } },
      },
    });
    await page.reload();
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await expect(page.getByLabel('当前段生成类型')).toHaveAttribute('data-value', 'I2VA');
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
