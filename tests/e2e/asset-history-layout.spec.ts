import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('image history wraps and keeps the adopted badge beside its timestamp', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '历史记录角色',
      design: '角色描述',
      prompt: '',
    });
    const imagePath = resolve('tests/fixtures/visuals/forest.png');
    for (let index = 0; index < 7; index += 1) {
      const version = await fixture.assets.addVersion(asset.id, imagePath);
      if (index === 6) fixture.assets.save({ ...asset, adoptedVersionId: version.id });
    }
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const history = page.locator('.image-asset-history');
      await expect(history.locator('button')).toHaveCount(7);
      const layout = await history.evaluate((element) => {
        const items = Array.from(element.querySelectorAll('button'));
        const adopted = items.find((item) => item.textContent?.includes('已采纳'))!;
        const time = adopted.querySelector('time')!.getBoundingClientRect();
        const badge = adopted.querySelector('[data-slot="badge"]')!.getBoundingClientRect();
        const parent = element.closest('.image-creation-editor-body')!;
        return {
          rows: new Set(items.map((item) => item.getBoundingClientRect().top)).size,
          horizontalOverflow: element.scrollWidth > element.clientWidth,
          sameLine: Math.abs(time.top + time.height / 2 - badge.top - badge.height / 2) < 1,
          badgeRight: badge.right > time.right,
          parentScrolls: parent.scrollHeight > parent.clientHeight,
        };
      });
      expect(layout.rows).toBeGreaterThan(1);
      expect(layout.horizontalOverflow).toBe(false);
      expect(layout.sameLine).toBe(true);
      expect(layout.badgeRight).toBe(true);
      expect(layout.parentScrolls).toBe(true);
    } finally {
      await app.close();
    }
  }));

test('can select and adopt any history version and delete unadopted versions', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '可切版本角色',
      design: '角色描述',
      prompt: '',
    });
    const imagePath = resolve('tests/fixtures/visuals/forest.png');
    await fixture.assets.addVersion(asset.id, imagePath);
    await fixture.assets.addVersion(asset.id, imagePath);
    const latest = await fixture.assets.addVersion(asset.id, imagePath);
    fixture.assets.save({ ...asset, adoptedVersionId: latest.id });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: `编辑素材 ${asset.name}` }).click();
      const history = page.locator('.image-asset-history');
      await expect(history.locator('button')).toHaveCount(3);
      // 默认选中最新且已采纳的版本，不能删除也不显示采纳按钮。
      await expect(history.locator('button').nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(history.locator('button').nth(0)).toContainText('已采纳');
      await expect(page.getByRole('button', { name: '删除当前历史版本' })).toHaveCount(0);

      // 选中较早的版本（第 3 项）并采纳它。
      await history.locator('button').nth(2).click();
      await expect(history.locator('button').nth(2)).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: '采纳', exact: true }).click();
      await expect(history.locator('button').nth(2)).toContainText('已采纳');
      await expect(history.locator('button').nth(0)).not.toContainText('已采纳');

      // 选中之前最新（现已未采纳）的版本并删除。
      await history.locator('button').nth(0).click();
      await page.getByRole('button', { name: '删除当前历史版本' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '删除', exact: true })
        .click();
      await expect(history.locator('button')).toHaveCount(2);
    } finally {
      await app.close();
    }
  }));
