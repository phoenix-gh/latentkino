import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

const SCREENSHOT_DIRECTORY =
  process.env.MK_STUDIO_SCREENSHOT_DIR ?? join(process.cwd(), 'test-results', 'framework-selects');

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.getByRole('button', { name: '外观设置', exact: true }).click();
  await page
    .getByRole('menuitemradio', { name: theme === 'dark' ? '深色' : '浅色', exact: true })
    .click();
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
  else await expect(page.locator('html')).not.toHaveClass(/dark/);
}

async function expectOptionUncovered(option: Locator) {
  // 浮动箭头会覆盖列表内部；仅检查选项处于屏幕内无法发现文字被箭头遮住。
  await expect
    .poll(() =>
      option.evaluate((element) => {
        const list = element.closest('[role="listbox"]')!;
        const popup = list.closest('[data-slot="select-content"]')!;
        const listBounds = list.getBoundingClientRect();
        const optionBounds = element.getBoundingClientRect();
        const upArrow = popup.querySelector('[data-slot="select-scroll-up-button"]');
        const downArrow = popup.querySelector('[data-slot="select-scroll-down-button"]');
        const upArrowBounds = upArrow?.checkVisibility()
          ? upArrow.getBoundingClientRect()
          : undefined;
        const downArrowBounds = downArrow?.checkVisibility()
          ? downArrow.getBoundingClientRect()
          : undefined;
        const visibleTop = Math.max(listBounds.top, upArrowBounds?.bottom ?? listBounds.top);
        const visibleBottom = Math.min(
          listBounds.bottom,
          downArrowBounds?.top ?? listBounds.bottom,
        );
        return Math.min(optionBounds.top - visibleTop, visibleBottom - optionBounds.bottom);
      }),
    )
    .toBeGreaterThanOrEqual(-0.5);
}

test('framework project and settings pickers preserve theme, keyboard, disabled and draft behavior', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    await mkdir(SCREENSHOT_DIRECTORY, { recursive: true });
    const firstProject = fixture.projects.save({
      ...fixture.project,
      name: '第一项目：雨夜城市里的连续镜头与角色素材制作计划',
    });
    fixture.projects.saveVideo({ ...fixture.video, title: '第一项目的当前作品' });
    const secondProject = fixture.projects.create({
      name: '第二项目：山谷清晨的长篇中文项目名称与图片工作流验证',
      defaultSpec: fixture.project.defaultSpec,
    });
    for (let index = 0; index < 38; index++) {
      fixture.projects.create({ name: `归档项目 ${index + 1}：包含中文长名称的素材与镜头计划` });
    }
    fixture.projects.rememberOpened(firstProject.id);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 960 });
      const projects = page.getByRole('combobox', { name: '切换项目', exact: true });
      await expect(projects).toHaveAttribute('data-state', 'closed');
      await expect(projects).toHaveAttribute('data-value', firstProject.id);
      const projectValue = projects.locator('.studio-select-value');
      await expect(projectValue).toHaveCSS('white-space', 'nowrap');
      await expect(projectValue).toHaveCSS('text-overflow', 'ellipsis');
      const triggerBounds = await projects.boundingBox();
      const valueBounds = await projectValue.boundingBox();
      const iconBounds = await projects.locator('[data-slot="native-select-icon"]').boundingBox();
      expect(valueBounds!.x + valueBounds!.width).toBeLessThanOrEqual(iconBounds!.x);
      expect(valueBounds!.y).toBeGreaterThanOrEqual(triggerBounds!.y);
      expect(valueBounds!.y + valueBounds!.height).toBeLessThanOrEqual(
        triggerBounds!.y + triggerBounds!.height,
      );
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await projects.click();
        const options = page.getByRole('listbox');
        await expect(options).toBeVisible();
        await expect(options.getByRole('option')).toHaveCount(40);
        await expect(options.getByRole('option', { selected: true })).toHaveText(firstProject.name);
        const themeColors = await options.evaluate((element) => {
          const probe = document.createElement('span');
          probe.style.backgroundColor = 'var(--popover)';
          probe.style.color = 'var(--popover-foreground)';
          element.append(probe);
          const expected = getComputedStyle(probe);
          const actual = getComputedStyle(element);
          const result = {
            actualBackground: actual.backgroundColor,
            actualForeground: actual.color,
            expectedBackground: expected.backgroundColor,
            expectedForeground: expected.color,
          };
          probe.remove();
          return result;
        });
        expect(themeColors.actualBackground).toBe(themeColors.expectedBackground);
        expect(themeColors.actualForeground).toBe(themeColors.expectedForeground);
        await page.screenshot({ path: join(SCREENSHOT_DIRECTORY, `project-${theme}.png`) });
        await expectOptionUncovered(options.getByRole('option', { selected: true }));
        await page.keyboard.press('End');
        await expect(options.getByRole('option').last()).toBeInViewport();
        await expectOptionUncovered(options.getByRole('option').last());
        await page.keyboard.press('Escape');
        await expect(options).toBeHidden();
        await expect(projects).toHaveAttribute('data-value', firstProject.id);
        await expect(projects).toBeFocused();
      }
      await projects.click();
      await page.getByRole('option', { name: secondProject.name, exact: true }).click();
      await expect(projects).toHaveAttribute('data-value', secondProject.id);
      await expect(page.locator('.breadcrumb')).toContainText(secondProject.name);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '图片生成', exact: true }).click();
      const settings = page.getByRole('region', { name: '工作站图片生成设置', exact: true });
      const source = settings.getByLabel('图片生成方式', { exact: true });
      await expect(source).toHaveAttribute('data-value', '');
      const sourceOptions = page.getByRole('listbox');
      for (const completionKey of ['Escape', 'Enter']) {
        await source.focus();
        await page.keyboard.press('Space');
        await expect(sourceOptions).toBeVisible();
        // Base UI 在下一动画帧转移焦点；可见时焦点可能仍在触发器上，需等选项实际就绪。
        await expect(sourceOptions.getByRole('option', { selected: true })).toBeFocused();
        await page.keyboard.press('End');
        await expect(sourceOptions.getByRole('option').last()).toBeFocused();
        await expect(sourceOptions.getByRole('option').last()).toHaveAttribute(
          'data-highlighted',
          '',
        );
        await page.keyboard.press(completionKey);
        await expect(sourceOptions).toBeHidden();
        await expect(source).toHaveAttribute(
          'data-value',
          completionKey === 'Enter' ? 'openai' : '',
        );
        await expect(source).toBeFocused();
      }
      const size = settings.getByLabel('图片尺寸', { exact: true });
      await expect(size).toBeDisabled();
      await expect(size).toHaveAttribute('data-value', '');
      const storedSettings = await page.evaluate(() => window.studio.settings.list());
      expect(storedSettings.ok && storedSettings.value.imageGenerationDefaults).toBeUndefined();
      await page.setViewportSize({ width: 900, height: 800 });
      await projects.click();
      const popupBounds = await page.getByRole('listbox').boundingBox();
      expect(popupBounds).toBeTruthy();
      expect(popupBounds!.x).toBeGreaterThanOrEqual(0);
      expect(popupBounds!.x + popupBounds!.width).toBeLessThanOrEqual(900);
      await page.screenshot({ path: join(SCREENSHOT_DIRECTORY, 'project-900.png') });
      await page.keyboard.press('Escape');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await application.close();
    }
  }));
