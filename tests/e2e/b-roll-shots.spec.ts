import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { seedStoryboard } from './helpers/storyboard';
import { launchDesktop } from './helpers/desktop';

const SCRIPT = [
  '第 3 场　内景. 厨房 - 上午',
  'Max',
  "I didn't mean to!",
  "【B-roll】讲解：I didn't mean to —— 道歉说不是故意的",
  'Mia',
  'Hurry up!',
  '【B-roll】讲解：Hurry up —— 催别人快点',
].join('\n');

// 模拟模型：按两条设计各返回一个 B-roll 段。
const REPLY = JSON.stringify(
  [0, 1].map((index) => ({
    index,
    title: index === 0 ? "讲解 · I didn't mean to" : '讲解 · Hurry up',
    description: '讲解',
    shots: [{ start: 0, end: 5, text: 'Max 对镜头说："It means: not on purpose."' }],
    seconds: 5,
    ambience: '',
    assetNames: [],
  })),
);

test('生成 B-roll：按剧本里的标记生成 B-roll 段，插入点可以编辑，普通分镜段也能标成 B-roll', async () => {
  test.setTimeout(120000);
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'c',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [
            { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: REPLY } },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const data = mkdtempSync(join(tmpdir(), 'mk-b-roll-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: '项目' });
  const video = projects.createVideo({ projectId: project.id, title: '视频' });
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
  db.put(
    'stage',
    randomUUID(),
    { videoId: video.id, stage: 'script', content: SCRIPT, status: 'confirmed', dependencyIds: [] },
    0,
    video.id,
  );
  new SettingsService(db, data, { get: () => '', set: () => {} }).saveProvider({
    name: 'mock',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    headers: [],
    enabled: true,
    models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 60000 }],
  });
  const assets = new AssetService(db, join(data, 'media'));
  seedStoryboard(db, projects, assets, video.id, [
    {
      title: '第 3 场 · 厨房',
      description: 'Max 打翻牛奶',
      seconds: 5,
      shots: [{ start: 0, end: 5, text: '近景，Max（男童声）说："Oops! I didn\'t mean to!"' }],
    },
  ]);
  db.close();

  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.getByRole('button', { name: '视频创作', exact: true }).click();
    await page.getByRole('button', { name: '生成 B-roll', exact: true }).click();
    await expect(page.getByText('已生成 2 个 B-roll 段')).toBeVisible();

    const rail = page.getByRole('complementary', { name: '分镜段列表' });
    const items = rail.locator('.board-rail-item');
    await expect(items).toHaveCount(3);
    await expect(items.nth(1)).toContainText("讲解 · I didn't mean to");
    await expect(items.nth(1)).toContainText('B-roll');
    await expect(items.nth(2)).toContainText('B-roll');

    // B-roll 段显示插入点（原句），可以修改并保存。
    await items.nth(1).click();
    const insertPoint = page.getByLabel('插入点（原句）');
    await expect(insertPoint).toHaveValue("I didn't mean to!");
    await insertPoint.fill('Oops!');
    await expect(insertPoint).toHaveValue('Oops!');
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
    await items.nth(2).click();
    await items.nth(1).click();
    await expect(page.getByLabel('插入点（原句）')).toHaveValue('Oops!');

    // 主线分镜段切成 B-roll 后，出现空的插入点。
    await items.nth(0).click();
    await expect(page.getByLabel('插入点（原句）')).toHaveCount(0);
    await page
      .getByRole('group', { name: '剪辑用途' })
      .getByRole('button', { name: 'B-roll' })
      .click();
    await expect(page.getByLabel('插入点（原句）')).toHaveValue('');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    server.close();
    rmSync(data, { recursive: true, force: true });
  }
});
