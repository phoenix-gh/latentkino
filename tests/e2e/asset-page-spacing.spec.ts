import { expect, test, type Locator, type Page } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

async function pageGeometry(page: Page, workbench: Locator) {
  await page.locator('.main-workspace').evaluate((element) => {
    element.scrollTop = 0;
  });
  return workbench.evaluate((element) => {
    const heading = element.querySelector('.ea-heading')!.getBoundingClientRect();
    const layout = element.querySelector('.ea-layout')!.getBoundingClientRect();
    const title = element.querySelector('.ea-heading h1')!.getBoundingClientRect();
    const workspace = getComputedStyle(element.closest('.main-workspace')!);
    return {
      headingX: heading.x,
      headingY: heading.y,
      titleHeight: title.height,
      layoutY: layout.y,
      padding: workspace.padding,
    };
  });
}

async function editorGeometry(page: Page) {
  return page.getByRole('region', { name: '图片创作', exact: true }).evaluate((element) => {
    const origin = element.querySelector('.image-creation-editor-body')!.getBoundingClientRect();
    return ['.image-description-composer', '.image-stage'].map((selector) => {
      const bounds = element.querySelector(selector)!.getBoundingClientRect();
      return {
        x: bounds.x - origin.x,
        y: bounds.y - origin.y,
        width: bounds.width,
        // 编辑器填满可用高度，两个入口底部内容不同，比较其余布局位置。
        height: selector === '.image-description-composer' ? undefined : bounds.height,
      };
    });
  });
}

for (const scope of ['shared', 'episode'] as const) {
  test(`${scope} asset pages keep the same spacing before, during and after editing`, async () =>
    withContinuousFixture(async (fixture) => {
      test.setTimeout(120000);
      fixture.db.put(
        'video',
        fixture.video.id,
        { ...fixture.video, productionMode: 'storyboard' },
        fixture.video.revision,
      );
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        videoId: scope === 'episode' ? fixture.video.id : undefined,
        type: 'character',
        name: '间距测试角色',
        design: '测试画面',
        prompt: '',
      });
      if (scope === 'episode') {
        fixture.db.put(
          'stage',
          'spacing-confirmed-assets',
          {
            videoId: fixture.video.id,
            stage: 'assets',
            status: 'confirmed',
            content: [],
          },
          0,
          fixture.video.id,
        );
      }
      const application = await launchDesktop(fixture.root);
      try {
        const page = await application.firstWindow();
        await page
          .getByRole('button', { name: scope === 'shared' ? '共享素材' : '素材准备', exact: true })
          .click();
        await expect(page.getByRole('button', { name: '新建素材', exact: true })).toHaveCount(0);
        const workbench = page.locator(
          scope === 'shared' ? '.shared-assets-workbench' : '.episode-assets-workbench',
        );
        const edit = page.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true });
        if (scope === 'shared') {
          const search = workbench.getByRole('textbox', { name: '搜索共享素材', exact: true });
          await expect(
            workbench.locator('.ea-heading').getByRole('textbox', { name: '搜索共享素材' }),
          ).toBeVisible();
          await search.fill('不存在的素材');
          await expect(edit).toHaveCount(0);
          await search.fill(asset.name);
          await expect(edit).toBeVisible();
          await search.clear();
        }
        for (const width of [1920, 1280, 900, 700]) {
          await page.setViewportSize({ width, height: 1000 });
          const before = await pageGeometry(page, workbench);
          await edit.click();
          await expect(page.getByRole('region', { name: '图片创作', exact: true })).toBeVisible();
          expect(await pageGeometry(page, workbench)).toEqual(before);
          const editingGeometry = scope === 'shared' ? await editorGeometry(page) : undefined;
          if (width > 760 && scope === 'episode') {
            const search = await workbench
              .getByRole('textbox', {
                name: '搜索本集素材',
                exact: true,
              })
              .boundingBox();
            const editor = await workbench.locator('.image-creation-editor').boundingBox();
            expect(search!.y).toBeCloseTo(editor!.y, 0);
          }
          await page.screenshot({ path: `.cache/${scope}-asset-spacing-editing-${width}.png` });
          await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
          expect(await pageGeometry(page, workbench)).toEqual(before);
          if (scope === 'shared') {
            await page.getByRole('button', { name: '创作图片', exact: true }).click();
            await expect(page.getByRole('region', { name: '图片创作', exact: true })).toBeVisible();
            expect(await pageGeometry(page, workbench)).toEqual(before);
            const creatingGeometry = await editorGeometry(page);
            expect(creatingGeometry.map(({ x, width, height }) => ({ x, width, height }))).toEqual(
              editingGeometry!.map(({ x, width, height }) => ({ x, width, height })),
            );
            await page.screenshot({ path: `.cache/shared-asset-spacing-creating-${width}.png` });
            await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
            expect(await pageGeometry(page, workbench)).toEqual(before);
          }
          await page.screenshot({ path: `.cache/${scope}-asset-spacing-overview-${width}.png` });
        }
      } finally {
        await application.close();
      }
    }));
}
