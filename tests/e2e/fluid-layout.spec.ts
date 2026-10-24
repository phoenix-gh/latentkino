import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { launchDesktop } from './helpers/desktop';

test('workspace pages expand at large resolutions without horizontal page overflow', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    applyContinuousPlan(
      f.db,
      f.projects,
      f.projects.workspace(f.video.id),
      Array.from({ length: 5 }, (_, i) => ({
        title: `段落 ${i + 1}`,
        description: '镜头沿森林小路向前移动',
        seconds: 1,
      })),
    );
    await seedResult(
      f,
      f.projects.workspace(f.video.id).segments[0].id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const size = async (selector: string) => {
        const box = await page.locator(selector).boundingBox();
        expect(box).not.toBeNull();
        return box!;
      };
      const fills = async (selector: string) => {
        await expect(page.locator(selector)).toBeVisible();
        const main = await size('.main-workspace'),
          content = await size(selector);
        expect(content.width).toBeGreaterThan(main.width - 90);
        expect(
          await page.locator('.main-workspace').evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      };
      await page.setViewportSize({ width: 1672, height: 1000 });
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      const baseline = await size('.editor-columns'),
        card = await size('.segment-card:first-child');
      for (const [width, height] of [
        [2560, 1440],
        [4608, 2574],
      ]) {
        await page.setViewportSize({ width, height });
        await fills('.continuous-workbench');
        expect((await size('.editor-columns')).height).toBeGreaterThan(baseline.height + 100);
        expect((await size('.segment-card:first-child')).width).toBeGreaterThan(card.width);
        await page.screenshot({
          path: `docs/verification/screenshots/fluid-generation-${width}.png`,
        });
      }
      await page.getByRole('button', { name: '创意开发', exact: true }).click();
      await fills('.creative-development');
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      await fills('.project-video-library');
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await expect(page.getByRole('heading', { name: /素材/ }).first()).toBeVisible();
      await page
        .locator('.project-nav')
        .getByRole('button', { name: '项目设置', exact: true })
        .click();
      await fills('.settings-form');
      await page.getByRole('button', { name: '模型与工作流', exact: true }).click();
      await fills('[role=tabpanel][data-state=active]');
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await fills('.editing-workbench');
      expect((await size('.edit-upper')).height).toBeGreaterThan(620);
      await page.screenshot({ path: 'docs/verification/screenshots/fluid-editing-4608.png' });
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
