import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { launchDesktop, closeDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ProjectService } from '../../src/features/projects/service';
import { H3ToolService } from '../../src/features/h3-tool/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('image history compares multiple images with a draggable wipe and keeps the input draft', async () => {
  test.setTimeout(120000);
  const directory = mkdtempSync(join(tmpdir(), 'mk-image-compare-'));
  const database = openDatabase(join(directory, 'studio.sqlite'));
  const assets = new AssetService(database, join(directory, 'media'));
  const settings = new SettingsService(database, directory, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'offline',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(database).save({
    name: 'Image compare',
    serviceId: service.id,
    outputType: 'image',
    modes: ['T2VA'],
    template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
    outputNodes: ['1'],
  });
  const jobs = new GenerationService(
    database,
    new ProjectService(database),
    assets,
    settings,
    () => {},
  );
  const tool = new H3ToolService(database, assets.media, settings, jobs, new LlmClient(), () => {});
  const ids: string[] = [];
  try {
    for (const [index, color] of ['red', 'blue', 'green'].entries()) {
      const path = join(directory, `${index}.png`);
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:s=${index === 2 ? '180x320' : '320x180'}`,
        '-vf',
        'drawbox=x=100:y=50:w=50:h=50:color=yellow:t=fill',
        '-frames:v',
        '1',
        '-threads',
        '1',
        path,
      ]);
      const file = await assets.media.importFile(path);
      const job = await tool.generateImage({
        prompt: `图片 ${index}`,
        target: { source: 'workflow', workflowId: workflow.id },
      });
      const resultId = randomUUID();
      database.put(
        'result',
        resultId,
        { jobId: job.id, projectId: job.projectId, fileId: file.id },
        0,
        job.id,
      );
      database.put(
        'job',
        job.id,
        { ...job, status: 'succeeded', resultIds: [resultId] },
        job.revision,
      );
      if (index === 1)
        database.put('favorite', randomUUID(), {
          name: '测试收藏图',
          kind: 'image',
          fileId: file.id,
          sourceKey: randomUUID(),
        });
      ids.push(job.id);
    }
  } finally {
    database.close();
  }
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    await page.getByRole('textbox', { name: '图片提示词', exact: true }).fill('保留当前输入');
    const previewSource = await page
      .getByRole('img', { name: '生成图片预览', exact: true })
      .getAttribute('src');
    const enlarge = page.getByRole('button', { name: '放大查看生成图片', exact: true });
    await enlarge.click();
    const zoomDialog = page.getByRole('dialog', { name: '生成图片大图预览', exact: true });
    await expect(
      zoomDialog.getByRole('img', { name: '生成图片原图', exact: true }),
    ).toHaveAttribute('src', previewSource!);
    await zoomDialog.getByRole('button', { name: '放大图片', exact: true }).click();
    await expect(zoomDialog.getByLabel('缩放比例', { exact: true })).toHaveText('125%');
    await zoomDialog.getByRole('button', { name: '适应窗口', exact: true }).click();
    await expect(zoomDialog.getByLabel('缩放比例', { exact: true })).toHaveText('100%');
    await page.keyboard.press('Escape');
    await expect(zoomDialog).toHaveCount(0);
    await enlarge.focus();
    await page.keyboard.press('Enter');
    await expect(zoomDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(zoomDialog).toHaveCount(0);
    await page.getByRole('button', { name: '对比图片', exact: true }).click();
    const open = page.getByRole('button', { name: '滑动对比', exact: true });
    await expect(open).toBeDisabled();
    await page.getByRole('checkbox', { name: `选择对比图片 ${ids[0]}`, exact: true }).check();
    await expect(open).toBeDisabled();
    for (const id of ids.slice(1))
      await page.getByRole('checkbox', { name: `选择对比图片 ${id}`, exact: true }).check();
    await open.click();
    const dialog = page.getByRole('dialog', { name: '图片滑动对比', exact: true });
    const slider = dialog.getByRole('slider', { name: '对比图片分隔位置', exact: true });
    const leftImage = dialog.getByRole('img', { name: '对比左图', exact: true });
    const rightImage = dialog.getByRole('img', { name: '对比右图', exact: true });
    await expect(slider).toBeEnabled();
    await expect(slider).toHaveValue('50');
    await expect(dialog).toHaveCSS('opacity', '1');
    const initialSource = await leftImage.getAttribute('src');
    const initialBounds = await leftImage.boundingBox();
    const bounds = (await slider.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(79);
    expect(await leftImage.boundingBox()).toEqual(initialBounds);
    await slider.focus();
    await slider.press('Home');
    await expect(slider).toHaveValue('0');
    await expect(dialog.locator('.tool-image-comparison-left')).toHaveCSS(
      'clip-path',
      'inset(0px 100% 0px 0px)',
    );
    await slider.press('End');
    await expect(slider).toHaveValue('100');
    await dialog.getByRole('button', { name: '居中', exact: true }).click();
    await expect(slider).toHaveValue('50');
    const leftSelect = dialog.getByRole('combobox', { name: '对比左图', exact: true });
    const rightSelect = dialog.getByRole('combobox', { name: '对比右图', exact: true });
    await selectOption(rightSelect, ids[2]);
    await expect(rightSelect).toHaveAttribute('data-value', ids[2]);
    await expect(slider).toBeEnabled();
    await selectOption(leftSelect, ids[2]);
    await expect(rightSelect).toHaveAttribute('data-value', ids[0]);
    await dialog.getByRole('button', { name: '交换左右图片', exact: true }).click();
    await expect(leftImage).toHaveAttribute('src', initialSource!);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(dialog).toHaveCSS('opacity', '1');
    await page.screenshot({
      path: join(tmpdir(), 'mk-image-comparison.png'),
      animations: 'disabled',
    });
    await rightImage.dispatchEvent('error');
    await expect(slider).toBeDisabled();
    await expect(dialog.getByRole('status')).toContainText('图片无法读取');
    await selectOption(rightSelect, ids[1]);
    await expect(slider).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '图片提示词', exact: true })).toHaveValue(
      '保留当前输入',
    );
    await open.click();
    await expect(slider).toHaveValue('50');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '取消对比', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: /^选择对比图片/ })).toHaveCount(0);
    const deletingCard = page.getByRole('button', { name: `查看图片任务 ${ids[0]}`, exact: true });
    const expectedDetailSource = await deletingCard.locator('img').getAttribute('src');
    await deletingCard.dblclick();
    const detail = page.getByRole('dialog', { name: '图片生成详情' });
    const detailImage = detail.getByRole('img', { name: '本次生成图片' });
    await expect(detailImage).toHaveAttribute('src', expectedDetailSource!);
    const detailPrompt = detail.getByText('图片 0', { exact: true });
    await expect(detailPrompt).toBeVisible();
    expect((await detailPrompt.boundingBox())!.x).toBeGreaterThan(
      (await detailImage.boundingBox())!.x,
    );
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    await deletingCard.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '作为参考图片' }).click();
    await expect(page.locator('.image-tool-references img')).toHaveCount(1);
    await page.getByRole('button', { name: '添加参考素材' }).click();
    const picker = page.getByRole('dialog', { name: '从收藏库选择' });
    const toolbarSearch = picker
      .locator('.modal-title-actions')
      .getByRole('searchbox', { name: '搜索收藏' });
    await expect(picker.getByRole('button', { name: '选择收藏 测试收藏图' })).toBeVisible();
    const populatedSize = await picker.boundingBox();
    await toolbarSearch.fill('无匹配图片');
    await expect(picker.getByText('没有匹配的收藏。')).toBeVisible();
    const emptySize = await picker.boundingBox();
    expect(emptySize!.height).toBeGreaterThanOrEqual(populatedSize!.width * 0.7);
    expect(Math.abs(emptySize!.height - populatedSize!.height)).toBeLessThan(2);
    await toolbarSearch.fill('');
    await queueOpenDialog(app, { canceled: true });
    await picker.getByRole('button', { name: '本地上传' }).click();
    await page.getByRole('button', { name: '选择收藏 测试收藏图' }).click();
    await page.getByRole('button', { name: '加入所选（1）' }).click();
    await expect(page.locator('.image-tool-references img')).toHaveCount(2);
    await page.getByRole('button', { name: '添加参考素材' }).click();
    await queueOpenDialog(app, { paths: [join(directory, '0.png')] });
    await picker.getByRole('button', { name: '本地上传' }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.locator('.image-tool-references img')).toHaveCount(3);
    await expect(page.getByRole('textbox', { name: '图片提示词', exact: true })).toHaveValue(
      '保留当前输入',
    );
    await deletingCard.click();
    const deletedSource = await page
      .getByRole('img', { name: '生成图片预览', exact: true })
      .getAttribute('src');
    const deleteButton = deletingCard
      .locator('..')
      .getByRole('button', { name: '删除图片历史', exact: true });
    await deleteButton.click();
    const confirmation = page.getByRole('alertdialog', { name: '删除图片历史', exact: true });
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await expect(deletingCard).toHaveCount(1);
    await deleteButton.click();
    await confirmation.getByRole('button', { name: '删除', exact: true }).click();
    await expect(deletingCard).toHaveCount(0);
    await expect(page.getByRole('img', { name: '生成图片预览', exact: true })).not.toHaveAttribute(
      'src',
      deletedSource!,
    );
    await expect(page.getByText('图片历史记录和生成文件已删除。', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('clearing the image generator persists a fresh draft', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-image-reset-'));
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    await page.evaluate(() =>
      localStorage.setItem(
        'image-tool-draft-v1',
        JSON.stringify({
          prompt: '待清空的描述',
          references: [{ fileId: crypto.randomUUID(), kind: 'image', name: '参考图' }],
          target: { source: 'workflow', workflowId: crypto.randomUUID() },
          aspectRatio: '16:9',
          resolution: '2K',
        }),
      ),
    );
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(page.getByLabel('图片提示词', { exact: true })).toHaveValue('待清空的描述');
    await expect(page.locator('.image-tool-references img')).toHaveCount(1);
    await page.getByRole('button', { name: '清空', exact: true }).click();
    await expect(page.getByLabel('图片提示词', { exact: true })).toHaveValue('');
    await expect(page.locator('.image-tool-references img')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '图片比例' })).toContainText('1:1');
    await expect(page.getByRole('combobox', { name: '图片分辨率' })).toContainText('1K');
    await expect(page.getByRole('combobox', { name: '生图方式' })).toContainText('默认生图方式');
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('image-tool-draft-v1')!)))
      .toEqual({
        prompt: '',
        references: [],
        aspectRatio: '1:1',
        resolution: '1K',
      });
    await page.locator('.sidebar').getByRole('button', { name: '视频生成', exact: true }).click();
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(page.getByLabel('图片提示词', { exact: true })).toHaveValue('');
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
