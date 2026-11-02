import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';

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
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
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
