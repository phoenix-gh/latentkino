import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop, closeDesktop } from './helpers/desktop';

test('video tool selects favorites for references, first and last frames, and keyframes', async () => {
  test.setTimeout(180000);
  const directory = mkdtempSync(join(tmpdir(), 'mk-favorite-picker-'));
  const database = openDatabase(join(directory, 'studio.sqlite'));
  const assets = new AssetService(database, join(directory, 'media'));
  const imagePath = join(directory, 'image.png');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=160x90',
    '-frames:v',
    '1',
    '-threads',
    '1',
    imagePath,
  ]);
  const audioPath = join(directory, 'audio.wav');
  writeFileSync(audioPath, 'audio fixture');
  for (const entry of [
    { path: imagePath, kind: 'image', name: '图片 · 2026/11/21 21:57:40' },
    { path: audioPath, kind: 'audio', name: '收藏声音' },
  ]) {
    const file = await assets.media.importFile(entry.path);
    database.put('favorite', randomUUID(), {
      fileId: file.id,
      kind: entry.kind,
      name: entry.name,
      sourceKey: randomUUID(),
    });
  }
  database.close();
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await page.getByRole('radio', { name: '参考', exact: true }).click();
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '从收藏库选择', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '从收藏库选择', exact: true });
    await expect(picker.getByRole('button', { name: '加入所选（0）' })).toBeDisabled();
    await picker
      .getByRole('button', { name: '选择收藏 图片 · 2026/11/21 21:57:40', exact: true })
      .click();
    await picker.getByRole('button', { name: '选择收藏 收藏声音', exact: true }).click();
    await picker.getByRole('button', { name: '加入所选（2）' }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.locator('.h3-media-card')).toHaveCount(2);
    await expect(page.locator('.h3-media-caption').first()).toHaveText('图1');
    const retention = page.getByRole('button', { name: '参考方式 图1', exact: true });
    await retention.click();
    const dialog = page.getByRole('dialog', { name: '参考方式：图1' });
    await dialog.getByRole('radio', { name: '弱参考' }).check();
    await dialog.getByLabel('保留说明').fill('只参考色调');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(retention).toHaveText('弱参考');
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await prompt.pressSequentially('@');
    await page.getByRole('option', { name: '@图1', exact: true }).click();
    await expect(prompt.locator('[data-type=mention]')).toHaveText('@图1');
    await page.getByRole('radio', { name: '首尾帧', exact: true }).click();
    for (const frame of ['首帧', '尾帧']) {
      await page.getByRole('button', { name: '选择素材', exact: true }).click();
      await page.getByRole('button', { name: `从收藏库选择${frame}`, exact: true }).click();
      await expect(
        picker.getByRole('button', { name: '选择收藏 图片 · 2026/11/21 21:57:40', exact: true }),
      ).toBeVisible();
      await expect(
        picker.getByRole('button', { name: '选择收藏 收藏声音', exact: true }),
      ).toHaveCount(0);
      await picker.getByRole('searchbox', { name: '搜索收藏' }).fill('不存在');
      await expect(picker.getByText('没有匹配的收藏。')).toBeVisible();
      await picker.getByRole('searchbox', { name: '搜索收藏' }).fill('21:57');
      await picker
        .getByRole('button', { name: '选择收藏 图片 · 2026/11/21 21:57:40', exact: true })
        .click();
      await picker.getByRole('button', { name: '加入所选（1）' }).click();
      await expect(picker).toHaveCount(0);
    }
    await expect(page.locator('.h3-media-card')).toHaveCount(2);
    await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    await page.getByRole('button', { name: '编辑镜头 1 分镜图', exact: true }).click();
    const board = page.getByRole('region', { name: '分镜图编辑', exact: true });
    await board.getByRole('button', { name: '从收藏库选择', exact: true }).click();
    await picker.getByRole('button', { name: '取消', exact: true }).click();
    await expect(board.getByRole('button', { name: '采用此版本', exact: true })).toBeDisabled();
    await board.getByRole('button', { name: '从收藏库选择', exact: true }).click();
    await picker
      .getByRole('button', { name: '选择收藏 图片 · 2026/11/21 21:57:40', exact: true })
      .click();
    await picker.getByRole('button', { name: '加入所选（1）' }).click();
    await expect(board.getByRole('button', { name: '放大分镜图', exact: true })).toBeVisible();
    await board.getByRole('button', { name: '采用此版本', exact: true }).click();
    await expect(board.getByText('已采用', { exact: true })).toBeVisible();
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
