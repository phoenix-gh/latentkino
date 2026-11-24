import { closeDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

/** 两个分镜段：第一段已采用一段视频（可截帧），第二段有两个镜头。 */
async function fixture() {
  const data = mkdtempSync(join(tmpdir(), 'mk-keyframes-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(data, 'media'));
  const project = projects.create({ name: 'keyframes' });
  const video = projects.createVideo({ projectId: project.id, title: 'keyframes' });
  const [first] = seedStoryboard(db, projects, assets, video.id, [
    {
      title: '冲上崖顶',
      description: '两人冲上崖顶',
      seconds: 3,
      shots: [{ start: 0, end: 3, text: '两人冲出林间出口' }],
    },
    {
      title: '跃出崖沿',
      description: '大嘴兜起栗栗跃出崖沿',
      seconds: 5,
      shots: [
        { start: 0, end: 2, text: '栗栗面部特写' },
        { start: 2, end: 5, text: '大嘴跃出崖沿' },
      ],
    },
  ]);
  const clip = join(data, 'fixture.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=24',
    '-t',
    '0.5',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  const file = await assets.media.importFile(clip);
  db.put('job', 'previous-job', { status: 'succeeded', snapshot: {} });
  db.put('result', 'previous-result', {
    projectId: project.id,
    videoId: video.id,
    segmentId: first.id,
    jobId: 'previous-job',
    fileId: file.id,
  });
  db.put('segment', first.id, { ...first, adoptedResultId: 'previous-result' }, first.revision);
  db.close();
  return data;
}

async function launch(data: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value),
  ) as Record<string, string>;
  return electron.launch({
    ...(process.env.MK_STUDIO_TEST_EXE
      ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
}

async function openSecondShot(page: Page) {
  await page.getByRole('button', { name: '视频创作', exact: true }).click();
  await page.getByRole('button', { name: '编辑分镜 2：跃出崖沿', exact: true }).click();
  return page.getByRole('list', { name: '镜头列表', exact: true });
}

test('adds keyframes from the context menu and the hover button, and they follow their shot', async () => {
  test.setTimeout(90000);
  const data = await fixture();
  const app = await launch(data);
  try {
    const page = await app.firstWindow();
    const list = await openSecondShot(page);
    const rows = list.getByRole('listitem');
    // 镜头文字以外的位置右键，只显示关键帧操作。
    await rows.nth(1).locator('.shot-timeline-times').click({ button: 'right' });
    await page
      .getByRole('menu', { name: 'Shot 2 操作', exact: true })
      .getByRole('menuitem', { name: '添加关键帧', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: '编辑 Shot 2 关键帧', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('tab', { name: '关键帧 · Shot 2', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // 没有关键帧的行不留缩略图位置。
    await expect(rows.nth(0).locator('.shot-timeline-keyframe')).toHaveCount(0);

    await rows.nth(0).hover();
    await page.getByRole('button', { name: '为 Shot 1 添加关键帧', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '编辑 Shot 1 关键帧', exact: true }),
    ).toBeVisible();
    await rows.nth(0).locator('.shot-timeline-times').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '设为首帧', exact: true }).click();
    await expect(rows.nth(0).locator('.shot-timeline-keyframe-badges')).toContainText('首帧');

    // 拖动第 2 个镜头到第 1 位：它的关键帧跟着移动，原来的首帧标记失效。
    await rows.nth(1).hover();
    await page
      .getByRole('button', { name: '拖动调整镜头 2 顺序', exact: true })
      .dragTo(rows.nth(0));
    await expect(page.getByLabel('镜头 1 画面', { exact: true })).toHaveText('大嘴跃出崖沿');
    await expect(rows.nth(0).locator('.shot-timeline-keyframe')).toHaveCount(1);
    await expect(
      page.locator('.shot-timeline-keyframe-badges').filter({ hasText: '首帧' }),
    ).toHaveCount(0);
    await rows.nth(0).hover();
    await rows.nth(0).getByRole('button', { name: '移除 Shot 1 关键帧' }).click();
    await expect(rows.nth(0).locator('.shot-timeline-keyframe')).toHaveCount(0);
    await expect(rows.nth(0).getByRole('button', { name: '为 Shot 1 添加关键帧' })).toBeEnabled();
    await expect(rows.nth(1).locator('.shot-timeline-keyframe')).toHaveCount(1);
    await page.getByRole('button', { name: '界面语言', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'English', exact: true }).click();
    await expect(page.locator('.board-rail-status[data-status="已采用"]').first()).toHaveText(
      'Applied',
    );
    await expect(page.getByText(/1\/2 selected/).first()).toBeVisible();
    const englishRows = page.locator('.shot-timeline-row');
    await englishRows.nth(1).hover();
    await englishRows
      .nth(1)
      .getByRole('button', { name: 'Remove Shot 2 keyframe', exact: true })
      .click();
    await expect(
      englishRows.nth(1).getByRole('button', { name: 'Add keyframe to Shot 2', exact: true }),
    ).toBeEnabled();
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('captures a frame from the previous segment as a keyframe', async () => {
  test.setTimeout(90000);
  const data = await fixture();
  const app = await launch(data);
  try {
    const page = await app.firstWindow();
    const list = await openSecondShot(page);
    await list.getByRole('listitem').nth(0).hover();
    await page.getByRole('button', { name: '为 Shot 1 添加关键帧', exact: true }).click();
    await page.getByRole('button', { name: '截取视频画面', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '截取视频画面 · Shot 1 关键帧', exact: true });
    await expect(dialog.getByLabel('截取画面的来源分镜段')).toContainText('冲上崖顶');
    await expect(dialog.getByLabel('截取画面的视频')).toBeVisible();
    await dialog.getByRole('button', { name: '截取当前帧加入关键帧', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '编辑 Shot 1 关键帧', exact: true }),
    ).toContainText('已采用');

    // 移除有图片的关键帧前要确认；图片留在本集画面中，重新添加后可以从素材选择找回。
    await list
      .getByRole('listitem')
      .nth(0)
      .locator('.shot-timeline-times')
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: '移除关键帧', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('移除 Shot 1 的关键帧？');
    await confirmation.getByRole('button', { name: '移除', exact: true }).click();
    await expect(page.getByRole('button', { name: '编辑 Shot 1 关键帧', exact: true })).toHaveCount(
      0,
    );
    await list.getByRole('listitem').nth(0).hover();
    await page.getByRole('button', { name: '为 Shot 1 添加关键帧', exact: true }).click();
    await page.getByRole('button', { name: '从素材选择', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '从素材选择 · Shot 1 关键帧', exact: true });
    await expect(picker.locator('article').filter({ hasText: '跃出崖沿 · Shot 1' })).toHaveCount(1);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
