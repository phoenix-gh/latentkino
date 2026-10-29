import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
test('workflow aspect ratio values persist and compile to the configured input', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-ratio-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'local',
    baseUrl: 'http://127.0.0.1:8188',
    headers: [],
    enabled: true,
  });
  new WorkflowService(db).save({
    name: 'ratio test',
    serviceId: service.id,
    outputType: 'video',
    modes: ['T2VA'],
    template: { '1': { class_type: 'SaveVideo', inputs: { ratio: 'original' } } },
    mappings: [{ source: 'aspectRatio', nodeId: '1', input: 'ratio' }],
  });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    ...(process.env.MK_STUDIO_TEST_EXE
      ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await selectOption(page.getByLabel('画面比例 目标 1 转换'), 'aspectRatioMap');
    await page.getByRole('button', { name: '添加比例映射', exact: true }).click();
    await page.getByLabel('画面比例 目标 1 比例 1', { exact: true }).fill('16:9');
    await page.getByLabel('画面比例 目标 1 工作流值 1', { exact: true }).fill('landscape');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '编辑', exact: true }).first().click();
    await expect(page.getByLabel('画面比例 目标 1 工作流值 1', { exact: true })).toHaveValue(
      'landscape',
    );
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ratio test', exact: true })).toHaveCount(1);
    const savedConfiguration = await page.evaluate(() => window.studio.settings.list());
    expect(savedConfiguration).toMatchObject({
      ok: true,
      value: {
        workflows: [
          expect.objectContaining({
            mappings: [
              expect.objectContaining({
                aspectRatioValues: [{ ratio: '16:9', value: 'landscape' }],
              }),
            ],
          }),
        ],
      },
    });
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
  }
  const saved = openDatabase(join(data, 'studio.sqlite'));
  const workflows = saved.list<any>('workflow');
  expect(workflows).toEqual([]);
  saved.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
