import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('generation redirects unplanned and stale ungenerated videos back to creative development', async () =>
  withContinuousFixture(async (f) => {
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: '创意开发', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '先完成创意开发', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toHaveCount(
        0,
      );
      await page.getByRole('button', { name: '返回创意开发', exact: true }).click();
      await expect(page.getByLabel('文字创意')).toBeVisible();
      const video = f.projects.workspace(f.video.id).video,
        segment = f.projects.workspace(video.id).segments[0];
      f.db.put('segment', segment.id, { ...segment, continuousPlanned: true }, segment.revision);
      f.db.put(
        'video',
        video.id,
        {
          ...video,
          continuous: {
            ...video.continuous!,
            motionIntent: '新的完整内容',
            planSource: '旧的完整内容',
          },
        },
        video.revision,
      );
      await page.reload();
      await expect(
        page.getByRole('button', { name: '确认并进入生成', exact: true }),
      ).toBeDisabled();
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '先完成创意开发', exact: true }),
      ).toBeVisible();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
