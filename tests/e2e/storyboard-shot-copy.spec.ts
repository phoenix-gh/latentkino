import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import type { Video } from '../../src/shared/domain';
import { seedStoryboard } from './helpers/storyboard';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

/** 视频已经走到视频创作阶段，打开应用后可以直接进入分镜段编辑。 */
function readyForProduction(db: ReturnType<typeof openDatabase>, video: Video) {
  db.put(
    'video',
    video.id,
    {
      ...video,
      stageStates: {
        brief: 'confirmed',
        script: 'confirmed',
        storyboard: 'confirmed',
        assets: 'confirmed',
        plan: 'pending_confirmation',
      },
    },
    video.revision,
  );
}

test('复制分镜段：未保存的修改一起复制到另一个视频的最前面，也能复制到本视频', async () => {
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-shot-copy-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(data, 'media'));
  const project = projects.create({ name: '项目' });
  const source = projects.createVideo({ projectId: project.id, title: 'EP01' });
  const target = projects.createVideo({ projectId: project.id, title: 'EP02' });
  readyForProduction(db, source);
  readyForProduction(db, db.require<Video>('video', target.id));
  const beat = (text: string) => [{ start: 0, end: 5, text }];
  seedStoryboard(db, projects, assets, source.id, [
    { title: '开场', description: 'Lily 起床', seconds: 5, shots: beat('Lily 伸懒腰') },
    { title: '厨房', description: '做蛋糕', seconds: 5, shots: beat('面粉飞起') },
  ]);
  seedStoryboard(db, projects, assets, target.id, [
    { title: '结尾', description: '庆祝', seconds: 5, shots: beat('全家举杯') },
  ]);
  db.close();

  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.getByRole('button', { name: /EP01$/ }).first().click();
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    const rail = page.getByRole('complementary', { name: '分镜段列表' });
    const items = rail.locator('.board-rail-item');
    await expect(items).toHaveCount(2);
    await expect(page.getByRole('tablist', { name: '旧版拆分段落' })).toHaveCount(0);
    await expect(page.locator('.board-video-stage')).toBeVisible();

    // 改了标题还没保存：复制前会先保存，复制出去的是改过的内容。
    await items.nth(0).click();
    await page.getByLabel('分镜段名称').fill('开场（改）');
    await page.getByRole('button', { name: '复制分镜段', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('目标视频')).toContainText('EP02');
    await expect(dialog.getByLabel('插入位置')).toContainText('第 1 段「结尾」之后');
    await selectOption(dialog.getByLabel('插入位置'), { label: '最前面' });
    await dialog.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByText('已复制到「EP02」第 1 段。')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();

    const targetTitles = await page.evaluate(async (videoId) => {
      const state = await window.studio.storyboard.get({ videoId });
      if (!state.ok) throw Error(state.error.message);
      return state.value.shots.map((shot) => shot.title);
    }, target.id);
    expect(targetTitles).toEqual(['开场（改）', '结尾']);
    // 本视频不变。
    await expect(items).toHaveCount(2);

    // 复制到本视频：放在第 1 段之后，载入后选中副本。
    await page.getByRole('button', { name: '复制分镜段', exact: true }).click();
    await selectOption(dialog.getByLabel('目标视频'), { label: 'EP01（本视频）' });
    await selectOption(dialog.getByLabel('插入位置'), { label: '第 1 段「开场（改）」之后' });
    await dialog.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByText('已复制为第 2 段。')).toBeVisible();
    await expect(items).toHaveCount(3);
    await expect(items.nth(1)).toContainText('开场（改）（副本）');
    await expect(items.nth(1)).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(data, { recursive: true, force: true });
  }
});
