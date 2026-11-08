import { closeDesktop, launchDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import type { BoardShot } from '../../src/features/storyboard/types';

// 分镜段多到列表需要滚动时，每一条仍保持完整高度，状态行不压到下一条上。
test('分镜段列表条目很多时不被压缩，相邻条目和状态行互不重叠', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-rail-'));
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
      content: Array.from({ length: 22 }, (_, index) => ({
        title: `悬崖崖顶 · 第 ${index + 1} 镜`,
        description: '栗栗抱着金松果冲到崖边',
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
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    const rail = page.getByRole('complementary', { name: '分镜段列表', exact: true });
    await expect(rail.getByRole('button', { name: /^编辑分镜 / })).toHaveCount(22);
    const boxes = await rail.locator('.board-rail-item').evaluateAll((items) =>
      items.slice(0, 6).map((item) => {
        const box = item.getBoundingClientRect();
        const status = item.querySelector('.board-rail-status')!.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, statusBottom: status.bottom };
      }),
    );
    for (const [index, box] of boxes.entries()) {
      expect(box.statusBottom).toBeLessThanOrEqual(box.bottom + 0.5);
      if (index > 0) expect(box.top).toBeGreaterThanOrEqual(boxes[index - 1].bottom - 0.5);
    }
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('长短 B-roll 标记在不同窗口宽度和缩略图状态下完整显示，不与标题重叠', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-rail-b-roll-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(data, 'media'));
  const project = projects.create({ name: '分镜列表布局' });
  const video = projects.createVideo({ projectId: project.id, title: 'B-roll 标记' });
  const cases = [
    { title: "讲解 · I didn't mean to do that, it was an accident", thumbnail: false },
    { title: '短句', thumbnail: false },
    { title: '讲解 · It does not matter, this very long title needs truncation', thumbnail: true },
    { title: '短句', thumbnail: true },
  ];
  seedStoryboard(
    db,
    projects,
    assets,
    video.id,
    cases.map(({ title }) => ({
      title,
      description: '解释台词的含义',
      seconds: 15,
      shots: [{ start: 0, end: 15, text: '讲解人面向镜头解释台词' }],
    })),
  );
  const thumbnailAsset = assets.create({
    projectId: project.id,
    videoId: video.id,
    type: 'frame',
    name: '分镜预览',
    description: '列表布局测试使用的分镜图',
  });
  await assets.addVersion(thumbnailAsset.id, resolve('tests/fixtures/visuals/forest.png'));
  const shots = db
    .list<BoardShot>('board_shot', video.id)
    .sort((first, second) => first.order - second.order);
  for (const [index, shot] of shots.entries()) {
    db.put(
      'board_shot',
      shot.id,
      {
        ...shot,
        roll: 'b-roll',
        gridAssetId: cases[index].thumbnail ? thumbnailAsset.id : undefined,
      },
      shot.revision,
    );
  }
  db.close();

  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('button', { name: '外观设置', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    const rail = page.getByRole('complementary', { name: '分镜段列表', exact: true });
    const items = rail.locator('.board-rail-item');
    await expect(items).toHaveCount(4);
    for (const [index, itemCase] of cases.entries()) {
      await expect(items.nth(index).locator('.board-roll-tag')).toHaveText('B-roll');
      await expect(items.nth(index).locator('.media-image')).toHaveCount(
        itemCase.thumbnail ? 1 : 0,
      );
    }

    for (const width of [1280, 1672, 1920]) {
      await test.step(`${width}px 窗口`, async () => {
        await page.setViewportSize({ width, height: 1000 });
        if (process.env.MK_RAIL_SCREENSHOT_DIR) {
          mkdirSync(process.env.MK_RAIL_SCREENSHOT_DIR, { recursive: true });
          await rail.screenshot({
            path: join(process.env.MK_RAIL_SCREENSHOT_DIR, `rail-${width}.png`),
          });
        }
        const measurements = await items.evaluateAll((elements) =>
          elements.map((element) => {
            const text = element.querySelector<HTMLElement>('.board-rail-text')!;
            const badge = element.querySelector<HTMLElement>('.board-roll-tag')!;
            const title = text.querySelector('strong')!;
            const textBounds = text.getBoundingClientRect();
            const badgeBounds = badge.getBoundingClientRect();
            const titleBounds = title.getBoundingClientRect();
            return {
              badgeOverflow: Math.max(
                textBounds.left - badgeBounds.left,
                badgeBounds.right - textBounds.right,
                textBounds.top - badgeBounds.top,
                badgeBounds.bottom - textBounds.bottom,
                0,
              ),
              titleSeparated:
                titleBounds.right <= badgeBounds.left + 0.5 ||
                titleBounds.bottom <= badgeBounds.top + 0.5 ||
                titleBounds.top >= badgeBounds.bottom - 0.5,
              horizontalOverflow: element.scrollWidth - element.clientWidth,
            };
          }),
        );
        for (const [index, measurement] of measurements.entries()) {
          const label = `${width}px，第 ${index + 1} 个分镜`;
          expect.soft(measurement.badgeOverflow, `${label}：标记完整显示`).toBeLessThanOrEqual(0.5);
          expect.soft(measurement.titleSeparated, `${label}：标题和标记互不重叠`).toBe(true);
          expect
            .soft(measurement.horizontalOverflow, `${label}：条目没有横向溢出`)
            .toBeLessThanOrEqual(1);
        }
      });
    }
    await items.nth(2).click();
    await expect(items.nth(2)).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
