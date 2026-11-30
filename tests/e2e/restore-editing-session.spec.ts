import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { closeDesktop } from './helpers/desktop';

test('重启后恢复最后的视频、制作步骤和选中的分镜段', async () => {
  test.setTimeout(90000);
  const data = mkdtempSync(join(tmpdir(), 'mk-last-session-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: '恢复项目' });
  projects.createVideo({ projectId: project.id, title: '第一个视频' });
  const video = projects.createVideo({ projectId: project.id, title: '继续编辑的视频' });
  const segment = projects.workspace(video.id).segments[0];
  db.put(
    'segment',
    segment.id,
    { ...segment, title: '第一段', description: '第一画面', plannedSeconds: 5 },
    segment.revision,
  );
  projects.newSegment(video.id, 1, '第二段', 5, '第二画面');
  const continuous = projects.createVideo({
    projectId: project.id,
    title: '持续镜头',
    productionMode: 'continuous',
    brief: '林间行进',
  });
  const firstContinuous = projects.workspace(continuous.id).segments[0];
  db.put(
    'segment',
    firstContinuous.id,
    { ...firstContinuous, title: '持续第一段', description: '林间行进', continuousPlanned: true },
    firstContinuous.revision,
  );
  const secondContinuous = projects.newSegment(continuous.id, 1, '持续第二段', 5, '抵达树林');
  db.put(
    'segment',
    secondContinuous.id,
    { ...secondContinuous, continuousPlanned: true },
    secondContinuous.revision,
  );
  db.put(
    'video',
    continuous.id,
    { ...continuous, continuous: { ...continuous.continuous, planSource: '林间行进' } },
    continuous.revision,
  );
  new AssetService(db, join(data, 'media')).create({
    projectId: project.id,
    type: 'prop',
    name: '恢复素材',
    description: '茶杯',
  });
  new AssetService(db, join(data, 'media')).create({
    projectId: project.id,
    videoId: video.id,
    type: 'scene',
    name: '本集场景',
    description: '房间',
  });
  db.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const options = {
    args: [process.env.MK_STUDIO_TEST_APP ?? resolve('.cache/e2e-app')],
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  };
  let app = await electron.launch(options);
  try {
    let page = await app.firstWindow();
    await page.getByRole('button', { name: '继续编辑的视频', exact: true }).click();
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    // 切换到其他视频再切回，制作步骤保持在视频创作，不跳回创意与脚本。
    await page.getByRole('button', { name: '第一个视频', exact: true }).click();
    await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '继续编辑的视频', exact: true }).click();
    await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '编辑分镜 2：第二段', exact: true }).click();
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await app.close();
    app = await electron.launch(options);
    page = await app.firstWindow();
    await expect(page.locator('.breadcrumb')).toContainText('继续编辑的视频');
    await expect(page.getByRole('heading', { name: '视频创作', exact: true })).toBeVisible();
    await expect(page.getByLabel('分镜段名称')).toHaveValue('第二段');
    await expect(page.getByRole('tab', { name: /分镜图/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByRole('button', { name: '素材准备', exact: true }).click();
    await page.getByRole('button', { name: '编辑素材 本集场景' }).click();
    await expect(page.getByRole('complementary', { name: '素材编辑' })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await app.close();
    app = await electron.launch(options);
    page = await app.firstWindow();
    await expect(page.getByRole('complementary', { name: '素材编辑' })).toBeVisible();
    await expect(page.getByRole('button', { name: '编辑素材 本集场景' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: '共享素材', exact: true }).click();
    await page.getByRole('button', { name: '编辑素材 恢复素材' }).click();
    await expect(page.getByRole('complementary', { name: '共享素材编辑' })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await app.close();
    app = await electron.launch(options);
    page = await app.firstWindow();
    await expect(page.getByRole('complementary', { name: '共享素材编辑' })).toBeVisible();
    await expect(page.getByRole('button', { name: '编辑素材 恢复素材' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: '持续镜头', exact: true }).click();
    await page.getByRole('button', { name: '视频生成', exact: true }).click();
    await page.getByRole('button', { name: '选择段落：持续第二段' }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await app.close();
    app = await electron.launch(options);
    page = await app.firstWindow();
    await expect(page.locator('.breadcrumb')).toContainText('持续镜头');
    await expect(page.getByRole('heading', { name: '视频生成', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '选择段落：持续第二段' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await app.close();
    const reopenedDb = openDatabase(join(data, 'studio.sqlite'));
    const reopenedProjects = new ProjectService(reopenedDb);
    const savedVideo = reopenedDb.require<import('../../src/shared/domain').Video>(
      'video',
      continuous.id,
    );
    reopenedProjects.removeVideo({ videoId: continuous.id, expectedRevision: savedVideo.revision });
    reopenedDb.close();
    app = await electron.launch(options);
    page = await app.firstWindow();
    await expect(page.locator('.breadcrumb')).toContainText('第一个视频');
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
