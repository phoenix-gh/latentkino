import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';

test('insertion preserves the second editor selection, undo and independent fragment copies', async () => {
  test.setTimeout(90_000);
  const directory = mkdtempSync(join(tmpdir(), 'mk-insert-ui-'));
  const database = openDatabase(join(directory, 'studio.sqlite'));
  const projects = new ProjectService(database);
  const project = projects.create({ name: '插入器测试项目' });
  projects.createVideo({ projectId: project.id, title: '木门', brief: '女孩走进森林。' });
  database.close();
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...environment, MK_STUDIO_DATA: directory, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    // 提示词模板页直接打开第一份模板的编辑框（内置默认 + 自定义，见 ADR-0003）。
    await expect(page.getByLabel('系统提示词模板')).toBeVisible();
    const system = page.getByLabel('系统提示词模板');
    const task = page.getByLabel('任务提示词模板');
    await system.fill('系统正文');
    await page.getByRole('tab', { name: '任务提示词', exact: true }).click();
    await task.fill('中文前段\n尾段');
    await task.evaluate((element: HTMLTextAreaElement) => {
      element.focus();
      element.setSelectionRange(2, 4);
    });
    await page.getByRole('button', { name: '插入到任务提示词正文', exact: true }).click();
    const browser = page.getByRole('dialog', { name: '插入占位符或提示词片段' });
    await browser.getByPlaceholder('搜索名称、标记或说明').fill('project_name');
    await browser.getByRole('button', { name: /项目名称.*project_name/ }).click();
    await expect(browser.getByText('当前值不可用', { exact: true })).toBeVisible();
    await browser.getByRole('button', { name: '插入所选内容', exact: true }).click();
    await expect(task).toHaveValue('中文{{project_name}}\n尾段');
    await page.getByRole('tab', { name: '系统提示词', exact: true }).click();
    await expect(system).toHaveValue('系统正文');
    await page.getByRole('tab', { name: '任务提示词', exact: true }).click();
    await task.press('Control+z');
    await expect(task).toHaveValue('中文前段\n尾段');
    await task.evaluate((element: HTMLTextAreaElement) => {
      element.focus();
      element.setSelectionRange(2, 4);
    });
    await task.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '选中文字另存为片段' }).click();
    await page.getByLabel('片段名称', { exact: true }).fill('中文片段');
    await page.getByRole('button', { name: '保存片段', exact: true }).click();
    await task.evaluate((element: HTMLTextAreaElement) => {
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    });
    await page.getByRole('button', { name: '插入到任务提示词正文', exact: true }).click();
    await browser.getByRole('tab', { name: '提示词片段', exact: true }).click();
    await browser.getByPlaceholder('搜索名称、标记或说明').fill('中文片段');
    await browser.getByRole('button', { name: '中文片段', exact: true }).click();
    await browser.getByRole('button', { name: '插入所选内容', exact: true }).click();
    await expect(task).toHaveValue('中文前段\n尾段前段');
    await page.getByRole('button', { name: '插入到任务提示词正文', exact: true }).click();
    await page.getByRole('button', { name: '关闭插入占位符或提示词片段' }).click();
    await expect(task).toHaveValue('中文前段\n尾段前段');
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
