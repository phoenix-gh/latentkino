import { openWorkflowSection } from './helpers/workflow-editor';
import { closeDesktop, launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, type Locator } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { compileWorkflow } from '../../src/features/workflows/compiler';

const DEFAULT_ASPECT_ROWS = [
  { ratio: '1:1', value: '1:1 (Square)' },
  { ratio: '2:3', value: '2:3 (Portrait Photo)' },
  { ratio: '3:2', value: '3:2 (Photo)' },
  { ratio: '3:4', value: '3:4 (Portrait Standard)' },
  { ratio: '4:3', value: '4:3 (Standard)' },
  { ratio: '9:16', value: '9:16 (Portrait Widescreen)' },
  { ratio: '16:9', value: '16:9 (Widescreen)' },
  { ratio: '21:9', value: '21:9 (Ultrawide)' },
];

test('aspect ratio defaults fill eight compact rows and preserve edits through refill and save', async () => {
  // 包含表格补全、切换转换方式、保存重开以及删除持久化，给后台窗口的动画留出时间。
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-ratio-'));
  createRatioWorkflow(data, 'original');
  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await openWorkflowSection(page, '参数设置');
    await page.getByRole('button', { name: '设置画面比例绑定', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '画面比例绑定设置', exact: true });
    await selectOption(dialog.getByLabel('画面比例 目标 1 转换'), 'aspectRatioMap');
    await expect(dialog.locator('.binding-aspect-row')).toHaveCount(8);
    expect(await readAspectRows(dialog)).toEqual(DEFAULT_ASPECT_ROWS);
    for (let index = 1; index <= 8; index++) {
      await expect(
        dialog.getByLabel(`画面比例 目标 1 值类型 ${index}`, { exact: true }),
      ).toHaveAttribute('data-value', 'string');
    }
    await expect(dialog).toHaveCSS('opacity', '1');
    await page.screenshot({
      path: join(tmpdir(), 'mk-aspect-ratio-defaults.png'),
      animations: 'disabled',
    });
    await dialog.getByLabel('画面比例 目标 1 工作流值 7', { exact: true }).fill('landscape');
    await dialog.getByRole('button', { name: '移除画面比例 目标 1 比例 2', exact: true }).click();
    await expect(dialog.locator('.binding-aspect-row')).toHaveCount(7);
    await dialog.getByRole('button', { name: '补全默认比例', exact: true }).click();
    const expectedRows = DEFAULT_ASPECT_ROWS.map((row) =>
      row.ratio === '16:9' ? { ...row, value: 'landscape' } : row,
    );
    const refilledRows = await readAspectRows(dialog);
    expect(refilledRows).toHaveLength(8);
    expect(refilledRows).toEqual(expect.arrayContaining(expectedRows));
    expect(new Set(refilledRows.map((row) => row.ratio)).size).toBe(8);
    // 再补全不能重复追加；切换转换方式也不能重置已经修改的工作流值。
    await dialog.getByRole('button', { name: '补全默认比例', exact: true }).click();
    expect(await readAspectRows(dialog)).toEqual(refilledRows);
    await selectOption(dialog.getByLabel('画面比例 目标 1 转换'), 'identity');
    await expect(dialog.locator('.binding-aspect-row')).toHaveCount(0);
    await selectOption(dialog.getByLabel('画面比例 目标 1 转换'), 'aspectRatioMap');
    expect(await readAspectRows(dialog)).toEqual(refilledRows);
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '编辑', exact: true }).first().click();
    await openWorkflowSection(page, '参数设置');
    await page.getByRole('button', { name: '设置画面比例绑定', exact: true }).click();
    expect(await readAspectRows(dialog)).toEqual(refilledRows);
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ratio test', exact: true })).toHaveCount(1);
    const savedConfiguration = await page.evaluate(() => window.studio.settings.list());
    expect(savedConfiguration.ok).toBe(true);
    if (!savedConfiguration.ok) throw new Error('读取已保存的工作流失败');
    const savedWorkflow = savedConfiguration.value.workflows.find(
      (workflow) => workflow.name === 'ratio test',
    );
    expect(savedWorkflow).toBeDefined();
    expect(savedWorkflow!.mappings[0].aspectRatioValues).toEqual(refilledRows);
    expect(compileWorkflow(savedWorkflow!, { aspectRatio: '16:9' })['1'].inputs.ratio).toBe(
      'landscape',
    );
    await expect(page.getByLabel('查看已移除工作流')).toHaveCount(0);
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ratio test', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ratio test', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '恢复', exact: true })).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ratio test', exact: true })).toHaveCount(0);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('numeric aspect inputs keep defaults empty and create numeric mapping rows', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-ratio-number-'));
  createRatioWorkflow(data, 1.78);
  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await openWorkflowSection(page, '参数设置');
    await page.getByRole('button', { name: '设置画面比例绑定', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '画面比例绑定设置', exact: true });
    await selectOption(dialog.getByLabel('画面比例 目标 1 转换'), 'aspectRatioMap');
    await expect(dialog.locator('.binding-aspect-row')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '补全默认比例', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: '添加比例映射', exact: true }).click();
    await expect(dialog.locator('.binding-aspect-row')).toHaveCount(1);
    await expect(dialog.getByLabel('画面比例 目标 1 值类型 1', { exact: true })).toHaveAttribute(
      'data-value',
      'number',
    );
    await expect(dialog.getByLabel('画面比例 目标 1 工作流值 1', { exact: true })).toHaveAttribute(
      'type',
      'number',
    );
    await dialog.getByLabel('画面比例 目标 1 比例 1', { exact: true }).fill('16:9');
    await dialog.getByLabel('画面比例 目标 1 工作流值 1', { exact: true }).fill('1.78');
    await dialog.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const savedConfiguration = await page.evaluate(() => window.studio.settings.list());
    expect(savedConfiguration).toMatchObject({
      ok: true,
      value: {
        workflows: [
          expect.objectContaining({
            mappings: [
              expect.objectContaining({ aspectRatioValues: [{ ratio: '16:9', value: 1.78 }] }),
            ],
          }),
        ],
      },
    });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

function createRatioWorkflow(directory: string, targetValue: string | number) {
  const database = openDatabase(join(directory, 'studio.sqlite'));
  try {
    const settings = new SettingsService(database, join(directory, 'media'), {
      get: () => '',
      set: () => {},
    });
    const service = settings.saveComfyService({
      name: 'local',
      baseUrl: 'http://127.0.0.1:8188',
      headers: [],
      enabled: true,
    });
    new WorkflowService(database).save({
      name: 'ratio test',
      serviceId: service.id,
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: { ratio: targetValue } } },
      mappings: [{ source: 'aspectRatio', nodeId: '1', input: 'ratio' }],
    });
  } finally {
    database.close();
  }
}

async function readAspectRows(dialog: Locator) {
  return dialog.locator('.binding-aspect-row').evaluateAll((rows) =>
    rows.map((row) => ({
      ratio: row.querySelector<HTMLInputElement>('input[aria-label*=" 比例 "]')!.value,
      value: row.querySelector<HTMLInputElement>('input[aria-label*=" 工作流值 "]')!.value,
    })),
  );
}
