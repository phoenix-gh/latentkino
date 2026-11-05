import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('storyboard segment durations update the total, survive switching and sync to video segments', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-duration-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: 'P' }),
    v = ps.createVideo({ projectId: p.id, title: 'V' });
  db.put(
    'stage',
    'storyboard-plan',
    {
      videoId: v.id,
      stage: 'storyboard',
      content: [
        { title: 'First', description: '女孩推开木门', seconds: 5 },
        { title: 'Second', description: '女孩走进森林', seconds: 5 },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    v.id,
  );
  db.close();
  const env: Record<string, string> = {
    ...(Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>),
    MK_STUDIO_DATA: data,
    MK_STUDIO_TEST: '1',
  };
  const app = await electron.launch({ args: [process.env.MK_STUDIO_TEST_APP ?? '.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    await page.getByRole('button', { name: '编辑分镜 2：Second', exact: true }).click();
    const seconds = page.getByLabel('时长（秒）', { exact: true });
    await expect(seconds).toHaveValue('5');
    await seconds.fill('6.5');
    await seconds.press('Enter');
    await expect(page.getByText('2 个 · 11.5 秒', { exact: true })).toBeVisible();
    // 分镜段草稿在切换时保留，不需要先保存。
    await page.getByRole('button', { name: '编辑分镜 1：First', exact: true }).click();
    await expect(seconds).toHaveValue('5');
    await page.getByRole('button', { name: '编辑分镜 2：Second', exact: true }).click();
    await expect(seconds).toHaveValue('6.5');
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
    const planned = await page.evaluate(async (id) => {
      const r = await window.studio.videos.get({ videoId: id });
      if (!r.ok) throw Error(r.error.message);
      return r.value.segments.map((segment) => segment.plannedSeconds);
    }, v.id);
    expect(planned).toEqual([5, 6.5]);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
