import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('片段速度：选 2×，时间轴标出倍速、时长减半，预览按两倍速播放，撤销恢复', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );

    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const clip = page.locator('.edit-timeline-clip.video').first();
      await clip.click({ position: { x: 30, y: 20 } });

      const properties = page.locator('.edit-properties');
      const duration = properties.locator('.edit-property-fact', { hasText: '片段时长' });
      await expect(duration).toContainText('1.00 秒');
      const widthBefore = (await clip.boundingBox())!.width;

      await properties
        .getByRole('radiogroup', { name: '片段速度' })
        .getByRole('radio', { name: '2×' })
        .click();
      await expect(duration).toContainText('0.50 秒');
      await expect(clip.getByLabel('速度 2 倍')).toBeVisible();
      await expect
        .poll(async () => (await clip.boundingBox())!.width / widthBefore)
        .toBeCloseTo(0.5, 1);

      // 播放时可见的 V1 视频元素按两倍速播放。
      await page.getByRole('button', { name: '播放剪辑预览', exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              [
                ...document.querySelectorAll<HTMLVideoElement>(
                  '.edit-program-stage video[data-track="video"]',
                ),
              ].find((node) => node.style.visibility === 'visible')?.playbackRate,
          ),
        )
        .toBe(2);

      // 撤销后回到 1×。
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(duration).toContainText('1.00 秒');
      await expect(clip.getByLabel('速度 2 倍')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
