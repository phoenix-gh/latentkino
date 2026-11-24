import { openWorkflowSection } from './helpers/workflow-editor';
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileDialogOptions } from '../../src/shared/desktop-dialogs';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { getNativeDialogCalls, queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';

const PNG_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

test('native image selection passes filters and multiple selection while upload cancellation creates no assets', async () =>
  withContinuousFixture(async (fixture) => {
    const directory = join(fixture.root, '原生图片选择');
    await mkdir(directory);
    const firstImage = join(directory, 'first.PNG');
    const secondImage = join(directory, 'second.webp');
    await writeFile(firstImage, PNG_IMAGE);
    await writeFile(secondImage, PNG_IMAGE);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const options: FileDialogOptions = {
        title: '测试原生图片选择',
        kind: 'open',
        multiple: true,
        extensions: ['png', 'webp'],
        initialPath: directory,
      };
      await queueOpenDialog(application, { canceled: true });
      expect(
        await page.evaluate((input) => window.studio.desktop.chooseFiles(input), options),
      ).toEqual({ ok: true, value: null });
      await queueOpenDialog(application, { paths: [firstImage, secondImage] });
      expect(
        await page.evaluate((input) => window.studio.desktop.chooseFiles(input), options),
      ).toEqual({
        ok: true,
        value: { paths: [firstImage, secondImage], overwrite: false },
      });
      const selectedCalls = await getNativeDialogCalls(application);
      const parentWindowId = await application.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id,
      );
      expect(selectedCalls[1]).toMatchObject({
        kind: 'open',
        parentWindowId,
        options: {
          title: options.title,
          defaultPath: directory,
          filters: [{ name: '支持的文件', extensions: ['png', 'webp'] }],
          properties: ['openFile', 'multiSelections'],
        },
      });

      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await queueOpenDialog(application, { canceled: true });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(0);
      await queueOpenDialog(application, { paths: [firstImage, secondImage] });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(2);
      expect(fixture.db.list('asset')).toHaveLength(2);
      expect(fixture.db.list('asset_version')).toHaveLength(2);
      await expect(page.getByRole('dialog', { name: options.title, exact: true })).toHaveCount(0);
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
    } finally {
      await application.close();
    }
  }));

test('native directory selection updates real media storage and cancellation preserves the selected directory', async () =>
  withContinuousFixture(async (fixture) => {
    const directory = join(fixture.root, '原生媒体目录');
    await mkdir(directory);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await queueOpenDialog(application, { paths: [directory] });
      const selected = await page.evaluate(() => window.studio.system.chooseMediaRoot());
      expect(selected.ok).toBe(true);
      const readMediaRoot = () =>
        page.evaluate(async () => {
          const result = await window.studio.settings.list();
          if (!result.ok) throw Error(result.error.message);
          return result.value.mediaRoot;
        });
      expect(await readMediaRoot()).toBe(directory);
      const calls = await getNativeDialogCalls(application);
      expect(calls[0]).toMatchObject({
        kind: 'open',
        parentWindowId: expect.any(Number),
        options: { title: '选择媒体存储目录', properties: ['openDirectory'] },
      });
      await queueOpenDialog(application, { canceled: true });
      expect(await page.evaluate(() => window.studio.system.chooseMediaRoot())).toEqual({
        ok: true,
        value: null,
      });
      expect(await readMediaRoot()).toBe(directory);
    } finally {
      await application.close();
    }
  }));

test('workflow JSON imports through a native file dialog and cancellation keeps the current editor', async () =>
  withContinuousFixture(async (fixture) => {
    const workflowJson = JSON.stringify({ '1': { class_type: 'SaveImage', inputs: {} } }, null, 2);
    const source = join(fixture.root, '工作流.json');
    await writeFile(source, workflowJson);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
      await openWorkflowSection(page, '工作流');
      await queueOpenDialog(application, { paths: [source] });
      await page.getByRole('button', { name: '选择 JSON 文件', exact: true }).click();
      await expect(page.getByLabel('工作流 API JSON', { exact: true })).toHaveValue(workflowJson);
      const calls = await getNativeDialogCalls(application);
      expect(calls[0]).toMatchObject({
        kind: 'open',
        parentWindowId: expect.any(Number),
        options: {
          title: '选择工作流 JSON',
          filters: [{ name: '支持的文件', extensions: ['json'] }],
          properties: ['openFile'],
        },
      });
      await queueOpenDialog(application, { canceled: true });
      await page.getByRole('button', { name: '选择 JSON 文件', exact: true }).click();
      await expect(page.getByLabel('工作流 API JSON', { exact: true })).toHaveValue(workflowJson);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(page.getByRole('dialog', { name: '选择工作流 JSON', exact: true })).toHaveCount(
        0,
      );
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
    } finally {
      await application.close();
    }
  }));

test('native media export honors cancellation, overwrite, extension confirmation and source file protection', async () =>
  withContinuousFixture(async (fixture) => {
    const source = join(fixture.root, 'source.png');
    const target = join(fixture.root, '已存在.png');
    await writeFile(source, PNG_IMAGE);
    await writeFile(target, '原始内容');
    const file = await fixture.assets.media.importFile(source);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const exportMedia = () =>
        page.evaluate((fileId) => window.studio.media.saveAs({ fileId }), file.id);
      await queueSaveDialog(application, { canceled: true });
      expect(await exportMedia()).toEqual({ ok: true, value: null });
      expect(await readFile(target, 'utf8')).toBe('原始内容');

      // 系统返回目标路径代表用户已完成原生覆盖确认，实际复制仍由应用执行。
      await queueSaveDialog(application, { path: target });
      expect(await exportMedia()).toEqual({ ok: true, value: { path: target } });
      expect(await readFile(target)).toEqual(PNG_IMAGE);
      const calls = await getNativeDialogCalls(application);
      expect(calls[1]).toMatchObject({
        kind: 'save',
        parentWindowId: expect.any(Number),
        options: {
          title: '导出媒体文件',
          filters: [{ name: '支持的文件', extensions: ['png'] }],
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        },
      });
      await expect(
        page.getByRole('alertdialog', { name: '覆盖已有文件', exact: true }),
      ).toHaveCount(0);

      const withoutExtension = join(fixture.root, '新导出');
      const finalPath = withoutExtension + '.png';
      await queueSaveDialog(application, { path: withoutExtension });
      expect(await exportMedia()).toEqual({ ok: true, value: { path: finalPath } });
      expect(await readFile(finalPath)).toEqual(PNG_IMAGE);
      expect(await getNativeDialogCalls(application)).toHaveLength(calls.length + 1);

      // 只有补后缀后发现已有文件，才让系统再次确认最终路径，防止绕过覆盖确认。
      const existingWithoutExtension = join(fixture.root, '补后缀已有文件');
      const existingFinalPath = existingWithoutExtension + '.png';
      await writeFile(existingFinalPath, '待覆盖的原内容');
      await queueSaveDialog(application, { path: existingWithoutExtension });
      await queueSaveDialog(application, { path: existingFinalPath });
      expect(await exportMedia()).toEqual({ ok: true, value: { path: existingFinalPath } });
      expect(await readFile(existingFinalPath)).toEqual(PNG_IMAGE);
      const overwriteCalls = await getNativeDialogCalls(application);
      expect(overwriteCalls.at(-1)).toMatchObject({
        kind: 'save',
        options: {
          defaultPath: existingFinalPath,
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        },
      });

      const canceledPath = join(fixture.root, '取消最终文件名');
      await writeFile(canceledPath + '.png', '取消后保留最终路径原内容');
      await queueSaveDialog(application, { path: canceledPath });
      await queueSaveDialog(application, { canceled: true });
      expect(await exportMedia()).toEqual({ ok: true, value: null });
      expect(await readFile(canceledPath + '.png', 'utf8')).toBe('取消后保留最终路径原内容');

      const storedSource = join(file.root, file.relativePath);
      await queueSaveDialog(application, { path: storedSource });
      const blocked = await exportMedia();
      expect(blocked.ok).toBe(false);
      expect(await readFile(storedSource)).toEqual(PNG_IMAGE);
    } finally {
      await application.close();
    }
  }));
