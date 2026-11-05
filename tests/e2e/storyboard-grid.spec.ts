import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { closeDesktop, launchDesktop } from './helpers/desktop';

test('storyboard segments show their grid layout and switch the storyboard image to a grid', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-grid-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  db.put(
    'stage',
    'storyboard-plan',
    {
      videoId: video.id,
      stage: 'storyboard',
      content: [
        {
          title: 'First',
          description: '女孩站在木门前',
          shots: [
            { start: 0, end: 2, text: '女孩走到门前' },
            { start: 2, end: 5, text: '女孩推开木门' },
          ],
          seconds: 5,
        },
        {
          title: 'Second',
          description: '女孩走进森林',
          shots: [{ start: 0, end: 1, text: '太快' }],
          seconds: 1,
        },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  db.close();
  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    const badge = page.getByTestId('board-panel-badge');
    await expect(badge).toHaveText('2 格 · 1×2');
    await page.getByRole('button', { name: '编辑分镜 2：Second', exact: true }).click();
    await expect(badge).toHaveText('无法排成宫格');
    await expect(badge).toHaveAttribute('title', /第 1 格只有 1 秒/);

    await page.getByRole('button', { name: '编辑分镜 1：First', exact: true }).click();

    // 本段简述默认三行高，内容超过三行后随内容变高。
    const description = page.getByLabel('本段简述', { exact: true });
    const lineHeight = await description.evaluate((node) =>
      parseFloat(getComputedStyle(node).lineHeight),
    );
    const emptyHeight = (await description.boundingBox())!.height;
    expect(emptyHeight).toBeGreaterThanOrEqual(lineHeight * 3);
    expect(emptyHeight).toBeLessThan(lineHeight * 4.5);
    await description.click();
    await page.keyboard.press('End');
    for (let index = 0; index < 5; index++) await page.keyboard.press('Enter');
    const grownHeight = (await description.boundingBox())!.height;
    expect(grownHeight).toBeGreaterThan(emptyHeight + lineHeight * 2);
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await page.getByRole('tab', { name: '宫格故事板', exact: true }).click();
    await expect(page.getByLabel('中文宫格提示词', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '生成宫格故事板', exact: true })).toBeVisible();
    // 没有关键帧时，“关键帧”一项不可点，提示在时间线中右键添加。
    const keyframeTab = page.getByRole('tab', { name: '关键帧', exact: true });
    await expect(keyframeTab).toBeDisabled();
    await expect(keyframeTab).toHaveAttribute('title', '在时间线中右键添加');
    await expect(page.getByRole('tab', { name: '起始帧', exact: true })).toHaveCount(0);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
