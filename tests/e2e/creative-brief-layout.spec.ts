import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';

for (const ratioLocked of [false, true]) {
  test(`creative brief uses common video ratios and respects project locking (${ratioLocked})`, async () =>
    withContinuousFixture(async (fixture) => {
      fixture.db.put(
        'video',
        fixture.video.id,
        { ...fixture.video, productionMode: 'storyboard' },
        fixture.video.revision,
      );
      if (ratioLocked) fixture.projects.save({ ...fixture.project, ratioLocked: true });
      const app = await launchDesktop(fixture.root);
      try {
        const page = await app.firstWindow();
        await page.setViewportSize({ width: 1920, height: 1100 });
        const brief = page.getByRole('region', { name: '创意', exact: true });
        const ratio = brief.getByLabel('视频比例', { exact: true });
        const resolution = brief.getByLabel('生成分辨率', { exact: true });
        await expect(resolution).toHaveAttribute('data-value', '720p');
        expect((await readSelectOptions(resolution)).map((option) => option.value)).toEqual([
          '480p',
          '720p',
        ]);
        await expect(brief.getByLabel('创意描述')).toBeVisible();
        await expect(brief.getByLabel('创意描述')).toHaveCSS('resize', 'none');
        await expect(page.getByLabel('故事脚本', { exact: true })).toHaveCSS('resize', 'none');
        await expect(brief.getByLabel('视频宽度（像素）')).toHaveCount(0);
        await expect(brief.getByLabel('视频高度（像素）')).toHaveCount(0);
        const layout = await page.locator('.creative-script').evaluate((element) => {
          const fields = Array.from(element.querySelectorAll('.creative-spec-fields > .field'));
          const briefPanel = element.querySelector('.creative-brief')!.getBoundingClientRect();
          const storyPanel = element.querySelector('.creative-story')!.getBoundingClientRect();
          const creativeInput = element.querySelector('.creative-input')!.getBoundingClientRect();
          const scriptInput = element.querySelector('.script-input')!.getBoundingClientRect();
          const workspace = element.closest('.main-workspace')!.getBoundingClientRect();
          const heading = element
            .querySelector('.creative-story-heading h2')!
            .getBoundingClientRect();
          const subtitle = element
            .querySelector('.creative-story-heading p')!
            .getBoundingClientRect();
          return {
            fieldRows: new Set(fields.map((field) => field.getBoundingClientRect().top)).size,
            inlineFields: fields.every((field) => {
              const label = field.querySelector('label')!.getBoundingClientRect();
              const control = field
                .querySelector('input, [data-slot="select-trigger"]')!
                .getBoundingClientRect();
              return (
                Math.abs(label.top + label.height / 2 - control.top - control.height / 2) < 2 &&
                label.right <= control.left
              );
            }),
            panelsBottomDifference: Math.abs(briefPanel.bottom - storyPanel.bottom),
            creativeHeight: creativeInput.height,
            scriptBottomGap: storyPanel.bottom - scriptInput.bottom,
            workspaceBottomGap: workspace.bottom - storyPanel.bottom,
            headingInline:
              heading.right <= subtitle.left &&
              Math.abs(heading.top - subtitle.top) < heading.height,
          };
        });
        expect(layout.fieldRows).toBe(1);
        expect(layout.inlineFields).toBe(true);
        expect(layout.panelsBottomDifference).toBeLessThan(1);
        expect(layout.creativeHeight).toBeGreaterThan(260);
        expect(layout.scriptBottomGap).toBeLessThan(30);
        expect(layout.workspaceBottomGap).toBeLessThan(50);
        expect(layout.headingInline).toBe(true);
        // 生成脚本按钮在创意描述框右下角，顶部操作栏不再重复。
        await expect(
          page.locator('.top-actions').getByRole('button', { name: 'LLM 生成', exact: true }),
        ).toHaveCount(0);
        const generatePosition = await brief.locator('.creative-composer').evaluate((element) => {
          const composer = element.getBoundingClientRect();
          const button = element
            .querySelector('.creative-composer-generate')!
            .getBoundingClientRect();
          const input = element.querySelector('.creative-input')!.getBoundingClientRect();
          return {
            rightGap: composer.right - button.right,
            bottomGap: composer.bottom - button.bottom,
            belowInput: button.top >= input.bottom - 1,
          };
        });
        expect(generatePosition.rightGap).toBeLessThan(16);
        expect(generatePosition.bottomGap).toBeLessThan(16);
        expect(generatePosition.belowInput).toBe(true);
        await expect(brief.getByLabel('时长（秒）')).toHaveAttribute('placeholder', '自动');
        for (const width of [1280, 900, 700]) {
          await page.setViewportSize({ width, height: 1000 });
          const compactLayout = await brief.locator('.creative-spec-fields').evaluate((element) => {
            const fields = Array.from(element.querySelectorAll(':scope > .field'));
            return {
              rows: new Set(fields.map((field) => field.getBoundingClientRect().top)).size,
              fits: element.scrollWidth <= element.clientWidth,
              controlsFit: fields.every((field) => {
                const bounds = field.getBoundingClientRect();
                const label = field.querySelector('label')!.getBoundingClientRect();
                const control = field
                  .querySelector('input, [data-slot="select-trigger"]')!
                  .getBoundingClientRect();
                return (
                  label.right <= control.left &&
                  control.right <= bounds.right + 1 &&
                  control.width >= 35
                );
              }),
            };
          });
          expect(compactLayout.rows).toBe(1);
          expect(compactLayout.fits).toBe(true);
          expect(compactLayout.controlsFit).toBe(true);
        }
        await page.setViewportSize({ width: 1920, height: 1100 });
        // 项目只锁定画面比例，分辨率仍可单独选择，并随创意一起保存。
        await selectOption(resolution, '480p');
        await page.getByRole('button', { name: '保存修改', exact: true }).click();
        await expect
          .poll(
            () =>
              fixture.db.require<typeof fixture.video>('video', fixture.video.id).spec.resolution,
          )
          .toBe('480p');
        await page.reload();
        await expect(resolution).toHaveAttribute('data-value', '480p');
        if (ratioLocked) {
          await expect(ratio).toBeDisabled();
          await expect(ratio).toHaveAttribute('title', '项目已锁定画面比例。');
        } else {
          const options = await readSelectOptions(ratio);
          expect(options.map((option) => option.value)).toEqual(['16:9', '9:16', '1:1']);
          await selectOption(ratio, '9:16');
          await brief.getByLabel('时长（秒）').fill('45');
          await brief.getByLabel('帧率', { exact: true }).fill('30');
          await expect(ratio).toHaveAttribute('data-value', '9:16');
          await expect(page.locator('.video-spec-bar')).toContainText('90 × 160');
          await brief.getByLabel('创意描述').fill('更新后的创意');
          await page.getByRole('button', { name: '保存修改', exact: true }).click();
          await expect
            .poll(() => fixture.db.require<typeof fixture.video>('video', fixture.video.id).brief)
            .toBe('更新后的创意');
          expect(
            fixture.db.require<typeof fixture.video>('video', fixture.video.id).spec,
          ).toMatchObject({
            aspectRatio: '9:16',
            width: 90,
            height: 160,
            fps: 30,
            targetSeconds: 45,
          });
          // 时长留空即自动：不固定时长，由剧本按剧情决定。
          await brief.getByLabel('时长（秒）').fill('');
          await page.getByRole('button', { name: '保存修改', exact: true }).click();
          await expect
            .poll(
              () =>
                fixture.db.require<typeof fixture.video>('video', fixture.video.id).spec
                  .targetSeconds,
            )
            .toBe('auto');
          await expect(page.locator('.video-spec-bar')).toContainText('目标时长自动');
        }
      } finally {
        await app.close();
      }
    }));
}

test('剧本阶段顶栏不显示按旧分段算的预计时长', async () =>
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
      await expect(page.getByRole('region', { name: '创意', exact: true })).toBeVisible();
      const specBar = page.locator('.spec-divider').locator('..');
      await expect(specBar).toContainText('目标');
      await expect(specBar).not.toContainText('预计');
    } finally {
      await app.close();
    }
  }));
