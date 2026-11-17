import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('时间轴缩放按视频记住：离开剪辑页再回来，沿用上次的比例', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const zoom = page.getByLabel('时间轴缩放');
      await expect(zoom).toHaveValue('80');
      await expect(zoom).toHaveAttribute('min', '10');
      await expect(zoom).toHaveAttribute('max', '150');
      await zoom.fill('10');
      await expect(zoom).toHaveValue('10');
      await zoom.fill('15');
      await expect(zoom).toHaveValue('15');
      await zoom.fill('150');
      await expect(zoom).toHaveValue('150');

      await page
        .getByRole('button', { name: /视频生成/ })
        .first()
        .click();
      await expect(zoom).toHaveCount(0);
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.getByLabel('时间轴缩放')).toHaveValue('150');
    } finally {
      await app.close();
    }
  }));
