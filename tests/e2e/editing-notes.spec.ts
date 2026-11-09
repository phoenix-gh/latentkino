import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { StoryboardService } from '../../src/features/storyboard/service';
import { SettingsService } from '../../src/features/settings/service';
import type { Segment, Video } from '../../src/shared/domain';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';
import { probeMedia } from '../../src/features/media/process';

const SCRIPT = [
  '第 1 场　内景. 厨房 - 上午',
  '【冷开场】',
  'Tom 端着蛋糕摔倒。',
  '第 2 场　内景. 客厅 - 上午',
  '【冷开场】',
  'Mia 大笑。',
].join('\n');

// 模拟模型：两个冷开场，第一个推荐第 1 段 0.2–0.8 秒。
const REPLY = JSON.stringify([
  {
    kind: '冷开场',
    title: 'Tom 摔倒',
    hint: 'Tom 端着蛋糕摔倒。',
    placement: 'start',
    seconds: 1,
    suggestions: [{ segment: 1, start: 0.2, end: 0.8 }],
  },
  {
    kind: '冷开场',
    title: 'Mia 大笑',
    hint: 'Mia 大笑。',
    placement: 'start',
    seconds: 1.5,
    suggestions: [],
  },
]);

test('剪辑占位：分析剧本列出冷开场，从推荐打开素材，按建议在片头创建占位', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(150000);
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
    const video = f.db.require<Video>('video', f.video.id);
    f.db.put('video', video.id, { ...video, productionMode: 'storyboard' }, video.revision);
    for (const [stage, content] of [
      ['script', SCRIPT],
      [
        'storyboard',
        [
          {
            title: '第 1 场 · 厨房',
            description: '摔倒',
            seconds: 1,
            ambience: '',
            shots: [{ start: 0, end: 1, text: 'Tom 端着蛋糕摔倒' }],
          },
          {
            title: '第 2 场 · 客厅',
            description: '大笑',
            seconds: 1,
            ambience: '',
            shots: [{ start: 0, end: 1, text: 'Mia 大笑' }],
          },
        ],
      ],
    ] as const)
      f.db.put(
        'stage',
        randomUUID(),
        { videoId: video.id, stage, content, status: 'confirmed', dependencyIds: [] },
        0,
        video.id,
      );
    new StoryboardService(f.db, f.projects, f.assets, {} as any, {} as any, {} as any).get({
      videoId: video.id,
    });
    for (const segment of f.projects.workspace(video.id).segments) {
      const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
      const adopted = await seedResult(f, segment.id, path);
      const current = f.db.require<Segment>('segment', segment.id);
      f.db.put(
        'segment',
        segment.id,
        {
          ...current,
          adoptedResultId: adopted.id,
          adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
          continuityState: 'confirmed',
        },
        current.revision,
      );
    }
    new SettingsService(f.db, f.root, { get: () => '', set: () => {} }).saveProvider({
      name: 'mock',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 60000 }],
    });

    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const videoClips = page.locator('.edit-timeline-clip.video');
      await expect(videoClips).toHaveCount(2);

      await page.getByRole('tab', { name: /^占位/ }).click();
      await page.getByRole('button', { name: '分析剧本', exact: true }).click();
      await expect(page.getByText('已分析出 2 个剪辑占位')).toBeVisible();
      await expect(page.locator('.edit-note-group-title').first()).toHaveText('冷开场 · 2');

      // 单击占位展开推荐素材，点推荐在素材监视器打开该段，入出点已设好。
      await page.getByRole('button', { name: '剪辑占位：冷开场 Tom 摔倒' }).click();
      await page.getByRole('button', { name: /第 1 场 · 厨房 · 0\.20–0\.80 秒/ }).click();
      await expect(page.getByLabel('入点时间')).toHaveText('00:00.20');
      await expect(page.getByLabel('出点时间')).toHaveText('00:00.80');

      await page.getByRole('button', { name: '按建议创建占位', exact: true }).click();
      await expect(videoClips).toHaveCount(4);
      await expect(videoClips.nth(0)).toHaveClass(/note/);
      await expect(videoClips.nth(1)).toHaveClass(/note/);
      await expect(videoClips.nth(0)).toContainText('冷开场 · Tom 摔倒');
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');

      // 占位块只是提醒：不能分割，右键菜单里也没有换轨。
      await videoClips.nth(0).click({ position: { x: 6, y: 20 } });
      await page.keyboard.press('s');
      await expect(videoClips).toHaveCount(4);
      await videoClips.nth(0).click({ button: 'right', position: { x: 40, y: 20 } });
      await expect(page.getByRole('menuitem', { name: '删除', exact: true })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /移到/ })).toHaveCount(0);
      await page.keyboard.press('Escape');

      // 节目监视器播到占位块：黑场上显示这里设计的环节。
      await page.locator('.timeline-editor-time-area-interact').click({ position: { x: 3, y: 5 } });
      await expect(page.locator('.edit-program-note')).toContainText('冷开场 · Tom 摔倒');

      // 把推荐的那段素材拖到第一个占位块上：换成普通片段，用推荐的 0.2–0.8 秒。
      await page.getByRole('tab', { name: '素材', exact: true }).click();
      await page
        .getByRole('button', { name: /预览素材：第 1 场 · 厨房/ })
        .dragTo(videoClips.nth(0), { targetPosition: { x: 6, y: 20 } });
      await expect(videoClips).toHaveCount(4);
      await expect(videoClips.nth(0)).not.toHaveClass(/note/);
      await expect(videoClips.nth(0)).toHaveAccessibleName(/选择剪辑片段：第 1 场 · 厨房/);
      await expect(page.getByLabel('入点（秒）')).toHaveValue('0.20');
      // 片段长度按 24 帧对齐：0.6 秒取整到 14 帧，出点 0.78。
      await expect(page.getByLabel('出点（秒）')).toHaveValue('0.78');

      // 导出时还有一个占位块没放素材：先确认，再跳过它导出。
      const exportPath = join(f.root, 'with-notes.mp4');
      await queueSaveDialog(app, { path: exportPath });
      await page.getByRole('button', { name: '导出成片', exact: true }).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm).toContainText('还有 1 个占位没有放素材，导出时会跳过它们');
      await confirm.getByRole('button', { name: '确认', exact: true }).click();
      await expect.poll(() => existsSync(exportPath), { timeout: 60000 }).toBe(true);
      // 0.6 秒推荐片段 + 两段各 1 秒，跳过 1.5 秒的占位块。
      expect((await probeMedia(exportPath)).durationSeconds).toBeCloseTo(2.6, 1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      server.close();
    }
  }));
