import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { launchDesktop } from './helpers/desktop';
test('continuous production reuses shared editor and segment cards with playable result previews preserving drafts', async () =>
  withContinuousFixture(async (f) => {
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '树林', description: '穿过树林', seconds: 1 },
      { title: '溪边', description: '抵达溪边', seconds: 1 },
    ]);
    const w = f.projects.workspace(f.video.id),
      clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      first = await seedResult(f, w.segments[0].id, clip),
      second = await seedResult(f, w.segments[1].id, clip);
    const s = f.projects.workspace(f.video.id).segments[0];
    f.db.put('segment', s.id, { ...s, adoptedResultId: first.id }, s.revision);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      await expect(page.getByLabel('当前段编辑', { exact: true })).toBeVisible();
      await page.getByLabel('本段画面与运动描述').fill('未保存的运动描述');
      for (const [title, id] of [
        ['树林', first.fileId],
        ['溪边', second.fileId],
      ]) {
        const thumbnail = page.getByRole('button', { name: `预览段落：${title}`, exact: true });
        await expect
          .poll(() => thumbnail.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth))
          .toBeGreaterThan(0);
        await thumbnail.click();
        const player = page.locator('video.full-preview');
        await expect(player).toHaveAttribute('src', `studio-media://media/${id}`);
        await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(160);
        await player.evaluate((v: HTMLVideoElement) => v.play());
        await expect
          .poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime))
          .toBeGreaterThan(0);
        await page.getByRole('button', { name: '关闭结果预览', exact: true }).click();
        await expect(page.getByLabel('本段画面与运动描述')).toHaveValue('未保存的运动描述');
      }
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
