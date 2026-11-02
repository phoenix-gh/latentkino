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
          motionIntent: '00-02s：女孩走到门前\n02-05s：女孩推开木门',
          seconds: 5,
        },
        { title: 'Second', description: '女孩走进森林', motionIntent: '00-01s：太快', seconds: 1 },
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
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await page.getByRole('tab', { name: '宫格故事板', exact: true }).click();
    await expect(page.getByLabel('中文宫格提示词', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '生成宫格故事板', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '使用上一段尾帧', exact: true })).toHaveCount(0);
    // 编写提示词前会先保存草稿，切换到宫格的选择不能在合并后台状态时被丢掉。
    await page.getByRole('button', { name: '编写宫格提示词', exact: true }).click();
    await expect(page.getByRole('tab', { name: '宫格故事板', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByLabel('中文宫格提示词', { exact: true })).toBeVisible();
    await expect
      .poll(() => {
        const check = openDatabase(join(data, 'studio.sqlite'));
        try {
          return check
            .list<{ title: string; imageKind?: string }>('board_shot', video.id)
            .find((shot) => shot.title === 'First')?.imageKind;
        } finally {
          check.close();
        }
      })
      .toBe('grid');
    await page.getByRole('tab', { name: '宫格故事板', exact: true }).click();
    await page.getByRole('tab', { name: '起始帧', exact: true }).click();
    await expect(page.getByLabel('中文图片提示词', { exact: true })).toBeVisible();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
