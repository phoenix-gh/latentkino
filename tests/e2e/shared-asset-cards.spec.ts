import { test, expect, type Locator } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import type { AssetEditableContent, Job } from '../../src/shared/domain';

const SCREENSHOT_DIRECTORY = join(tmpdir(), 'mk-asset-card-overview-20261027');

async function expectFullImageCard(card: Locator) {
  const measurements = await card.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const artwork = element.querySelector(
      '.asset-art .media-image, .asset-art .media-placeholder',
    )!;
    const artworkBounds = artwork.getBoundingClientRect();
    const caption = element.querySelector('.asset-card-body')!;
    const captionBounds = caption.getBoundingClientRect();
    const heading = element.querySelector('h3')!;
    const typeBadge = caption.querySelector('[data-slot="badge"]')!;
    const typeBounds = typeBadge.getBoundingClientRect();
    const menu = element.querySelector('button[aria-label^="素材操作 "]')!;
    const menuBounds = menu.getBoundingClientRect();
    const background = getComputedStyle(caption).backgroundColor;
    return {
      ratio: bounds.width / bounds.height,
      artworkTopGap: artworkBounds.top - bounds.top,
      artworkBottomGap: bounds.bottom - artworkBounds.bottom,
      artworkWidthGap: bounds.width - artworkBounds.width,
      captionHeight: captionBounds.height,
      captionBottomGap: bounds.bottom - captionBounds.bottom,
      captionBackground: background,
      headingOverflow: getComputedStyle(heading).textOverflow,
      headingInside: heading.getBoundingClientRect().right <= typeBounds.left,
      badgeInside: typeBounds.right <= bounds.right && typeBounds.left >= bounds.left,
      menuInside:
        menuBounds.left >= bounds.left &&
        menuBounds.right <= bounds.right &&
        menuBounds.top >= bounds.top &&
        menuBounds.top - bounds.top <= 24 &&
        menuBounds.bottom < captionBounds.top,
      menuWidth: menuBounds.width,
      menuHeight: menuBounds.height,
    };
  });
  expect((await card.boundingBox())!.width).toBeCloseTo(216, 0);
  expect(measurements.menuWidth).toBeCloseTo(28, 0);
  expect(measurements.menuHeight).toBeCloseTo(28, 0);
  expect(measurements.ratio).toBeCloseTo(16 / 9, 2);
  expect(measurements.artworkTopGap).toBeCloseTo(1, 0);
  expect(measurements.artworkBottomGap).toBeCloseTo(1, 0);
  expect(measurements.artworkWidthGap).toBeCloseTo(2, 0);
  expect(measurements.captionHeight).toBeCloseTo(32, 0);
  expect(measurements.captionBottomGap).toBeCloseTo(1, 0);
  expect(measurements.captionBackground).toMatch(/rgba\(.+, 0\.[0-5]\d*\)/);
  expect(measurements.headingOverflow).toBe('ellipsis');
  expect(measurements.headingInside).toBe(true);
  expect(measurements.badgeInside).toBe(true);
  expect(measurements.menuInside).toBe(true);
  await expect(card.locator('.asset-actions, .version-list')).toHaveCount(0);
}

test('shared asset overview cards keep full image proportions, compact captions and usable action menus', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    await mkdir(SCREENSHOT_DIRECTORY, { recursive: true });
    const character = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '林间女孩',
      brief: '黄色雨衣，清晨森林',
      design: '黄色雨衣，清晨森林',
      prompt: 'A girl in a forest',
    });
    await fixture.assets.addVersion(character.id, resolve('tests/fixtures/visuals/character.png'));
    const scene = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '森林小路',
      description: '树影中的石门',
    });
    await fixture.assets.addVersion(scene.id, resolve('tests/fixtures/visuals/forest.png'));
    const longName = '这是一张用于检查长名称与素材类型徽标不会溢出卡片的空图片道具';
    fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: longName,
      description: '暂无图片',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '外观设置', exact: true }).click();
      await page.getByRole('menuitemradio', { name: '浅色', exact: true }).click();
      await expect(page.getByRole('complementary', { name: '共享素材编辑' })).toHaveCount(0);
      for (const width of [1920, 1280, 900, 700]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const name of [character.name, scene.name, longName]) {
          const card = page
            .locator('.asset-card')
            .filter({ has: page.getByRole('heading', { name, exact: true }) });
          await expectFullImageCard(card);
          const menuTrigger = card.getByRole('button', { name: `素材操作 ${name}`, exact: true });
          await menuTrigger.click();
          const menu = page.getByRole('menu');
          await expect(menu.getByRole('menuitem', { name: '编辑素材', exact: true })).toBeVisible();
          await expect(menu.getByRole('menuitem', { name: '导入图片', exact: true })).toBeVisible();
          await expect(
            menu.getByRole('menuitem', { name: '生成参考图', exact: true }),
          ).toBeVisible();
          await expect(menu.getByRole('menuitem', { name: '生成历史', exact: true })).toBeVisible();
          await expect(
            menu.getByRole('menuitem', { name: `删除资产 ${name}`, exact: true }),
          ).toBeVisible();
          await expect(
            card.getByRole('button', { name: `编辑素材 ${name}`, exact: true }),
          ).toHaveAttribute('aria-pressed', 'false');
          await expect(page.getByRole('complementary', { name: '共享素材编辑' })).toHaveCount(0);
          await page.keyboard.press('Escape');
          await expect(menu).toHaveCount(0);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        ).toBe(true);
        if (width === 1920 || width === 700)
          await page.screenshot({
            path: join(SCREENSHOT_DIRECTORY, `overview-light-${width}.png`),
          });
      }

      await page.setViewportSize({ width: 1920, height: 1000 });
      const characterCard = page
        .locator('.asset-card')
        .filter({ has: page.getByRole('heading', { name: character.name, exact: true }) });
      const actions = characterCard.getByRole('button', {
        name: `素材操作 ${character.name}`,
        exact: true,
      });
      await actions.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(actions).toBeFocused();
      await actions.click();
      await page.getByRole('menuitem', { name: '编辑素材', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      for (const width of [1920, 1280, 900, 700]) {
        await page.setViewportSize({ width, height: 1000 });
        await expectFullImageCard(characterCard);
        if (width > 760) {
          const cardBounds = await characterCard.boundingBox();
          const editorBounds = await page.locator('.image-creation-editor').boundingBox();
          expect(editorBounds!.x - cardBounds!.x - cardBounds!.width).toBeCloseTo(22, 0);
          expect(
            await page
              .locator('.ea-library')
              .evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true);
        }
      }
      await page.setViewportSize({ width: 1920, height: 1000 });
      await expect(editor.getByLabel('画面描述', { exact: true })).toHaveText('黄色雨衣，清晨森林');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expectFullImageCard(characterCard);
      await page.getByRole('button', { name: '外观设置', exact: true }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: join(SCREENSHOT_DIRECTORY, 'overview-dark-1920.png') });
      expect(pageErrors).toEqual([]);
    } finally {
      await application.close();
    }
  }));

test('shared asset generation history previews retained images and exposes their matching snapshots', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'GeneratedCharacter'.repeat(9),
      brief: '正式版红色雨衣',
      design: '正式美术设定',
      prompt: 'Official red raincoat',
    });
    const legacyImage = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    // 旧记录没有完整的内容快照，历史抽屉应解释缺失，不能以当前编辑内容伪造。
    fixture.db.put(
      'asset_version',
      legacyImage.id,
      { ...legacyImage, contentSnapshot: undefined },
      legacyImage.revision,
    );
    const generatedContent: AssetEditableContent = {
      name: asset.name,
      type: 'character',
      brief: '生成时的蓝色雨衣',
      design: '生成时的蓝色雨衣美术设定',
      prompt: 'Generated blue raincoat',
      promptFormat: 'complete',
    };
    const generatedJob = fixture.db.put(
      'job',
      randomUUID(),
      {
        assetId: asset.id,
        projectId: fixture.project.id,
        status: 'succeeded',
        correlationId: randomUUID(),
        sourceRevision: asset.revision,
        resultIds: [],
        snapshot: {
          assetContent: generatedContent,
          videoSpec: fixture.project.defaultSpec,
          prompt: 'Generated blue raincoat',
          prompts: {
            zh: 'Generated blue raincoat',
            en: '',
            submitLanguage: 'zh',
            syncState: 'synced',
          },
          description: generatedContent.brief,
          references: [],
          plannedSeconds: 0,
          seed: 456,
        },
      },
      0,
      fixture.project.id,
    ).data as Job;
    await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/character.png'),
      generatedJob.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `素材操作 ${asset.name}`, exact: true }).click();
      await page.getByRole('menuitem', { name: '生成历史', exact: true }).click();
      const history = page.getByRole('dialog', { name: `生成历史 · ${asset.name}`, exact: true });
      await expect(history).toBeVisible();
      await expect(
        history.getByRole('button', { name: '预览历史图片 1', exact: true }),
      ).toBeVisible();
      await expect(
        history.getByRole('button', { name: '预览历史图片 2', exact: true }),
      ).toBeVisible();
      const snapshots = history.getByText('生成快照', { exact: true });
      await expect(snapshots).toHaveCount(2);
      await snapshots.nth(0).click();
      await snapshots.nth(1).click();
      await expect(
        history.getByText('此历史图片未保存完整素材快照。', { exact: true }),
      ).toBeVisible();
      await expect(history).toContainText('生成时的蓝色雨衣美术设定');
      await expect(history).toContainText('Generated blue raincoat');
      for (const index of [1, 2]) {
        await history.getByRole('button', { name: `预览历史图片 ${index}`, exact: true }).click();
        const preview = page.getByRole('dialog', { name: '素材版本预览', exact: true });
        await expect(preview.getByRole('img')).toBeVisible();
        await preview.getByRole('button', { name: '关闭素材版本预览', exact: true }).click();
        await expect(preview).toHaveCount(0);
        await expect(history).toBeVisible();
      }
      const closeHistory = history.getByRole('button', {
        name: `关闭生成历史 · ${asset.name}`,
        exact: true,
      });
      await expect(closeHistory).toBeInViewport();
      await closeHistory.click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}`, exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      await editor.getByRole('button', { name: '生成历史', exact: true }).click();
      await expect(history).toBeVisible();
    } finally {
      await application.close();
    }
  }));

test('image creation imports the latest draft and preserves inputs when expansion or saving blocks closing', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '创作守卫角色',
      brief: '正式角色描述',
      design: 'Official visual description',
      prompt: 'Official prompt',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1920, height: 1000 });
      await application.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        const authoringReady = new Promise<void>((release) => {
          (globalThis as any).releaseMenuAuthoring = release;
        });
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (method === 'assets.import') {
            (globalThis as any).menuImportInput = input;
            return { ok: true, value: null };
          }
          if (
            method === 'authoring.generateAssetStage' ||
            method === 'authoring.generateImageCreationStage'
          ) {
            (globalThis as any).menuAuthoringPending = true;
            await authoringReady;
            return {
              ok: true,
              value: {
                text: 'Expanded visual description',
                templateVersionId: 'builtin:asset:character:design:v1',
              },
            };
          }
          if (method === 'assets.saveDraft' && (globalThis as any).failMenuDraftSaves) {
            return {
              ok: false,
              error: { code: 'TEST_SAVE_FAILURE', message: '创作窗口草稿仍未保存。' },
            };
          }
          return original(event, method, input);
        });
      });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 创作守卫角色', exact: true }).click();
      const imageCreation = page.getByRole('region', { name: '图片创作', exact: true });
      const editor = imageCreation.getByRole('complementary', { name: '共享素材编辑' });
      const description = editor.getByLabel('画面描述', { exact: true });
      await expect(description).toHaveText('Official visual description');
      await description.fill('导入前刚刚输入的最新画面描述');
      await editor.getByRole('button', { name: '导入图片', exact: true }).click();
      await expect
        .poll(() => application.evaluate(() => (globalThis as any).menuImportInput))
        .toMatchObject({ assetId: asset.id, draftRevision: expect.any(Number) });
      const importedDraft = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, asset.id);
      expect(importedDraft.content.design).toBe('导入前刚刚输入的最新画面描述');
      expect(await application.evaluate(() => (globalThis as any).menuImportInput)).toEqual({
        assetId: asset.id,
        draftRevision: importedDraft.revision,
      });
      expect(fixture.db.require<typeof asset>('asset', asset.id).design).toBe(
        'Official visual description',
      );
      await editor.getByRole('button', { name: '扩写', exact: true }).click();
      const simpleDescription = page.getByRole('dialog', { name: '简单描述', exact: true });
      await simpleDescription.getByRole('button', { name: '扩写画面描述', exact: true }).click();
      await expect
        .poll(() => application.evaluate(() => Boolean((globalThis as any).menuAuthoringPending)))
        .toBe(true);
      await expect(page.locator('button[aria-label="素材操作 创作守卫角色"]')).toBeDisabled();
      await application.evaluate(() => (globalThis as any).releaseMenuAuthoring());
      await expect(simpleDescription).toHaveCount(0);
      await application.evaluate(() => {
        (globalThis as any).failMenuDraftSaves = true;
      });
      await description.fill('持续保存失败时必须保留的本地画面描述');
      await expect(
        page.locator('.image-creation-editor-heading').getByText('保存失败', { exact: true }),
      ).toBeVisible({ timeout: 15000 });
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(imageCreation).toBeVisible();
      await expect(description).toHaveText('持续保存失败时必须保留的本地画面描述');
      await expect(
        page.locator('.image-creation-editor-heading').getByText('保存失败', { exact: true }),
      ).toBeVisible();
      expect(fixture.db.require<typeof asset>('asset', asset.id).deletedAt).toBeUndefined();
      await application.evaluate(() => {
        (globalThis as any).failMenuDraftSaves = false;
      });
      await page
        .locator('.image-creation-editor-heading')
        .getByRole('button', { name: '重试保存', exact: true })
        .click();
      await expect(
        page.locator('.image-creation-editor-heading').getByText('已自动保存', { exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(imageCreation).toHaveCount(0);
    } finally {
      await application.close();
    }
  }));
