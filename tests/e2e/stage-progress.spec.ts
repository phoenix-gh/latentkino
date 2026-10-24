import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
test('video generation check follows adopted segments rather than stale stage flags', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        continuousPlanned: true,
        adoptedResultId: 'adopted',
        adoptedSelection: { resultId: 'adopted', inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        step = page.locator('.stage-nav').getByRole('button', { name: '视频生成', exact: true });
      await expect(step.locator('.step-check')).toHaveCount(1);
      // Editing an adopted segment invalidates its continuity; refresh must remove the check.
      await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        const s = r.value.segments[0];
        const saved = await window.studio.segments.save({ ...s, description: '新的动作描述' });
        if (!saved.ok) throw Error(saved.error.message);
      }, f.video.id);
      await page.reload();
      await expect(step.locator('.step-check')).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
