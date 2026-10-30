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
      const fills = async (selector: string, containerSelector = '.main-workspace') => {
        await expect(page.locator(selector)).toBeVisible();
        const container = await size(containerSelector);
        const content = await size(selector);
        expect(content.width).toBeGreaterThan(container.width - 90);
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
      expect((await size('.project-settings-page')).width).toBe(1040);
      const projectSettingsMargins = await page
        .locator('.project-settings-page')
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return { left: parseFloat(style.marginLeft), right: parseFloat(style.marginRight) };
        });
      expect(projectSettingsMargins.left).toBeGreaterThan(0);
      expect(projectSettingsMargins.left).toBeCloseTo(projectSettingsMargins.right, 1);
      await fills('.ps-frame', '.project-settings-page');
      await fills('.ps-content [role=tabpanel][data-state=active]', '.ps-content');
      await page.getByRole('button', { name: '设置', exact: true }).click();
      // 设置采用居中的限宽侧栏布局，面板应铺满右侧内容栏，而不是整个工作台。
      expect((await size('.settings-page')).width).toBe(1500);
      const settingsMargins = await page.locator('.settings-page').evaluate((element) => {
        const style = getComputedStyle(element);
        return { left: parseFloat(style.marginLeft), right: parseFloat(style.marginRight) };
      });
      expect(settingsMargins.left).toBeGreaterThan(0);
      expect(settingsMargins.left).toBeCloseTo(settingsMargins.right, 1);
      await fills('[role=tabpanel][data-state=active]', '.settings-content');
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await fills('.editing-workbench');
      expect((await size('.edit-upper')).height).toBeGreaterThan(620);
      await page.screenshot({ path: 'docs/verification/screenshots/fluid-editing-4608.png' });
    } finally {
      await app.close();
    }
  }));
