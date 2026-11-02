import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';

// 中间的分镜内容很长时，页面滚动只移动中间栏，左侧分镜段列表和右侧制作栏固定在原位。
test('分镜与生成页滚动时，左侧分镜段列表和右侧制作栏保持固定', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-sticky-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  const longText = Array.from({ length: 60 }, (_, index) => `${index}s：栗栗向右奔跑。`).join('\n');
  db.put(
    'stage',
    'storyboard-plan',
    {
      videoId: video.id,
      stage: 'storyboard',
      content: Array.from({ length: 6 }, (_, index) => ({
        title: `悬崖崖顶 · 第 ${index + 1} 段`,
        description: longText,
        motionIntent: longText,
        seconds: 4,
      })),
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  db.close();
  const env: Record<string, string> = {
    ...(Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
      ),
    ) as Record<string, string>),
    MK_STUDIO_DATA: data,
    MK_STUDIO_TEST: '1',
  };
  const app = await electron.launch({ args: [process.env.MK_STUDIO_TEST_APP ?? '.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    const rail = page.getByRole('complementary', { name: '分镜段列表', exact: true });
    const production = page.getByRole('complementary', { name: '分镜段制作', exact: true });
    await expect(rail).toBeVisible();
    await expect(production).toBeVisible();
    const tops = () =>
      page.evaluate(() => ({
        rail: document.querySelector('.board-rail')!.getBoundingClientRect().top,
        production: document.querySelector('.board-production')!.getBoundingClientRect().top,
        contentScroll: document.querySelector('.board-content')!.scrollTop,
        pageScroll: document.querySelector('.main-workspace')!.scrollTop,
      }));
    const before = await tops();
    await page.locator('.board-content').hover();
    await page.mouse.wheel(0, 900);
    await expect.poll(async () => (await tops()).contentScroll).toBeGreaterThan(300);
    await page.locator('.board-rail').hover();
    await page.mouse.wheel(0, 900);
    await page.locator('.board-production').hover();
    await page.mouse.wheel(0, 900);
    const after = await tops();
    expect(after.pageScroll).toBe(0);
    expect(Math.abs(after.rail - before.rail)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.production - before.production)).toBeLessThanOrEqual(1);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
