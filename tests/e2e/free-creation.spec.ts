import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { seedStoryboard } from './helpers/storyboard';
import { getNativeDialogCalls, queueSaveDialog } from './helpers/native-dialogs';

// 空数据目录启动，从界面新建自由创作项目和视频。
async function launchEmpty() {
  const data = mkdtempSync(join(tmpdir(), 'mk-free-'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  return { app, data };
}

async function cleanup(app: ElectronApplication, data: string) {
  await closeDesktop(app);
  rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

test('新建自由创作项目与视频，步骤为素材、视频创作、成片剪辑', async () => {
  test.setTimeout(120000);
  const { app, data } = await launchEmpty();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建项目' }).first().click();
    await page.getByLabel('项目名称').fill('自由项目');
    await selectOption(page.getByLabel('制作方式'), 'free');
    await page.getByRole('button', { name: '创建并打开' }).click();
    await page.getByRole('button', { name: '新建视频' }).first().click();
    await expect(page.getByLabel('制作方式')).toHaveCount(0);
    await page.getByLabel('视频名称').fill('第一支');
    await page.getByRole('button', { name: '创建并打开' }).click();
    for (const label of ['素材', '视频创作', '成片剪辑'])
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '创意与脚本', exact: true })).toHaveCount(0);
  } finally {
    await cleanup(app, data);
  }
});

test('项目里还没有视频时可以在项目设置里修改制作方式，有视频后只读', async () => {
  test.setTimeout(120000);
  const { app, data } = await launchEmpty();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建项目' }).first().click();
    await page.getByLabel('项目名称').fill('改方式项目');
    await selectOption(page.getByLabel('制作方式'), 'storyboard');
    await page.getByRole('button', { name: '创建并打开' }).click();

    await page.getByRole('button', { name: '项目设置', exact: true }).click();
    const settings = page.getByRole('region', { name: '项目设置', exact: true });
    await selectOption(settings.getByLabel('制作方式', { exact: true }), 'free');
    await settings.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(settings.getByText('设置已保存', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '新建视频' }).first().click();
    await page.getByLabel('视频名称').fill('第一支');
    await page.getByRole('button', { name: '创建并打开' }).click();
    for (const label of ['素材', '视频创作', '成片剪辑'])
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '创意与脚本', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: '项目设置', exact: true }).click();
    const locked = settings.getByLabel('制作方式', { exact: true });
    await expect(locked).toHaveValue('自由创作');
    await expect(locked).toHaveAttribute('readonly', '');
  } finally {
    await cleanup(app, data);
  }
});

test('自由创作的素材页没有脚本入口，视频创作页手动添加分镜段', async () => {
  test.setTimeout(120000);
  const { app, data } = await launchEmpty();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '新建项目' }).first().click();
    await page.getByLabel('项目名称').fill('自由项目');
    await selectOption(page.getByLabel('制作方式'), 'free');
    await page.getByRole('button', { name: '创建并打开' }).click();
    await page.getByRole('button', { name: '新建视频' }).first().click();
    await page.getByLabel('视频名称').fill('第一支');
    await page.getByRole('button', { name: '创建并打开' }).click();

    await page.getByRole('button', { name: '素材', exact: true }).click();
    await expect(page.getByRole('heading', { name: '素材准备', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '从脚本提取' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '故事脚本', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '添加条目' })).toBeVisible();

    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await expect(page.getByText('添加一段开始创作', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '规划分镜' })).toHaveCount(0);
    await page.getByRole('button', { name: '添加一段', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '本段简述', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '重新规划' })).toHaveCount(0);
  } finally {
    await cleanup(app, data);
  }
});

test('自由创作可选首尾帧并添加尾帧，故事创作没有首尾帧', async () => {
  test.setTimeout(150000);
  const data = mkdtempSync(join(tmpdir(), 'mk-free-fl-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const service = new ProjectService(db);
  const story = service.create({ name: '故事项目' });
  service.createVideo({ projectId: story.id, title: '故事视频' });
  const free = service.create({ name: '自由项目', productionMode: 'free' });
  service.createVideo({ projectId: free.id, title: '自由视频' });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    const modes = page.getByRole('radiogroup', { name: '视频生成方式' });
    // 打开自由项目，在视频创作页添加一段并保存。
    await selectOption(page.getByLabel('切换项目'), { label: '自由项目' });
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await page.getByRole('button', { name: '添加一段', exact: true }).click();
    await page.getByRole('textbox', { name: '本段简述', exact: true }).fill('刺猬在雨夜奔跑');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '添加尾帧' })).toHaveCount(0);
    await modes.getByText('首尾帧生视频', { exact: true }).click();
    await expect(page.getByText('首尾帧生成需要 Shot 1 首帧和尾帧。')).toBeVisible();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await page.getByRole('button', { name: '添加尾帧' }).click();
    await expect(page.getByRole('tab', { name: '尾帧', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText('段尾帧：采用后作为视频结尾的画面。')).toBeVisible();
    await expect(page.getByRole('button', { name: '编辑尾帧' })).toBeVisible();

    // 故事创作视频的生成方式里没有首尾帧。
    await selectOption(page.getByLabel('切换项目'), { label: '故事项目' });
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await page.getByRole('button', { name: '手动添加分镜段', exact: true }).click();
    await expect(modes.getByText('参考生视频', { exact: true })).toBeVisible();
    await expect(modes.getByText('首尾帧生视频', { exact: true })).toHaveCount(0);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('视频创作页直接导出这一段的采用版本', async () => {
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-free-export-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const service = new ProjectService(db);
  const assets = new AssetService(db, join(data, 'media'));
  const project = service.create({ name: '自由项目', productionMode: 'free' });
  const video = service.createVideo({ projectId: project.id, title: '雨夜' });
  const [segment, other] = seedStoryboard(db, service, assets, video.id, [
    {
      title: '奔跑',
      description: '刺猬奔跑',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '奔跑' }],
    },
    {
      title: '回头',
      description: '刺猬回头',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '回头' }],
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
  db.put('job', 'export-job', { status: 'succeeded', snapshot: {} });
  db.put('result', 'export-result', {
    projectId: project.id,
    videoId: video.id,
    segmentId: segment.id,
    jobId: 'export-job',
    fileId: file.id,
  });
  db.put('segment', segment.id, { ...segment, adoptedResultId: 'export-result' }, segment.revision);
  db.close();
  const target = join(data, 'exported.mp4');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? '.'],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await page.getByRole('tab', { name: /^视频/ }).click();
    const exportButton = page.getByRole('button', { name: '导出这一段', exact: true });
    await queueSaveDialog(app, { path: target });
    await exportButton.click();
    await expect(page.getByText('已导出这一段')).toBeVisible();
    expect(statSync(target).size).toBe(statSync(clip).size);
    const saveCall = (await getNativeDialogCalls(app)).find((call) => call.kind === 'save');
    expect(String(saveCall?.options.defaultPath)).toContain('雨夜-奔跑.mp4');
    // 没有采用版本的段不显示导出按钮。
    await page.getByRole('button', { name: `编辑分镜 2：${other.title}`, exact: true }).click();
    await expect(exportButton).toHaveCount(0);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
