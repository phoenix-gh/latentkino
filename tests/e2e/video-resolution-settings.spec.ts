import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';

for (const mode of ['continuous', 'storyboard', 'free'] as const) {
  test(`${mode} video settings persist the generation resolution`, async () =>
    withContinuousFixture(async (fixture) => {
      fixture.db.put(
        'video',
        fixture.video.id,
        {
          ...fixture.video,
          productionMode: mode,
          stageStates: {
            brief: 'confirmed',
            script: 'confirmed',
            storyboard: 'confirmed',
            plan: 'confirmed',
          },
        },
        fixture.video.revision,
      );
      const app = await launchDesktop(fixture.root);
      try {
        const page = await app.firstWindow();
        if (mode === 'storyboard')
          await page.getByRole('button', { name: '视频创作', exact: true }).click();
        await page.getByRole('button', { name: '视频设置', exact: true }).click();
        let dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
        let resolution = dialog.getByLabel('生成分辨率', { exact: true });
        await expect(resolution).toHaveAttribute('data-value', '720p');
        expect((await readSelectOptions(resolution)).map((item) => item.value)).toEqual([
          '480p',
          '720p',
        ]);
        await selectOption(resolution, '480p');
        await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
        await expect(
          dialog.getByRole('button', { name: '保存视频设置', exact: true }),
        ).toBeDisabled();
        expect(
          fixture.db.require<typeof fixture.video>('video', fixture.video.id).spec.resolution,
        ).toBe('480p');
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
        await page.getByRole('button', { name: '视频设置', exact: true }).click();
        dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
        resolution = dialog.getByLabel('生成分辨率', { exact: true });
        await expect(resolution).toHaveAttribute('data-value', '480p');
      } finally {
        await app.close();
      }
    }));
}

test('creative script draft retains the resolution saved in video settings', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '视频设置', exact: true });
      await selectOption(dialog.getByLabel('生成分辨率', { exact: true }), '480p');
      await dialog.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '保存视频设置', exact: true }),
      ).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      const brief = page.getByRole('region', { name: '创意', exact: true });
      await expect(brief.getByLabel('生成分辨率', { exact: true })).toHaveAttribute(
        'data-value',
        '480p',
      );
      await brief.getByLabel('创意描述').fill('继续编辑创意');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(() => fixture.db.require<typeof fixture.video>('video', fixture.video.id).brief)
        .toBe('继续编辑创意');
      expect(
        fixture.db.require<typeof fixture.video>('video', fixture.video.id).spec.resolution,
      ).toBe('480p');
    } finally {
      await app.close();
    }
  }));
