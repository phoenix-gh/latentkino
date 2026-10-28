import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { resolve } from 'node:path';
import { AuthoringService } from '../../src/features/authoring/service';

test('shared and episode assets can be deleted, canceled deletion keeps the asset, pinned images survive', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    const old = f.projects.workspace(f.video.id).video;
    f.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const shared = f.assets.create({
        projectId: f.project.id,
        name: '共享角色',
        type: 'character',
        description: 'Shared',
      }),
      local = f.assets.create({
        projectId: f.project.id,
        videoId: f.video.id,
        name: '本集角色',
        type: 'character',
        description: 'Local',
      }),
      v = await f.assets.addVersion(shared.id, resolve('tests/fixtures/visuals/forest.png'));
    const s = f.projects.workspace(f.video.id).segments[0];
    f.projects.saveSegment({
      ...s,
      references: [{ assetVersionId: v.id, role: 'character', slot: 0 }],
    });
    new AuthoringService(f.db, f.projects, {} as any, {} as any).save({
      videoId: f.video.id,
      stage: 'storyboard',
      content: [
        {
          title: '镜头',
          description: '共享角色在树林里',
          seconds: 5,
          assetNames: ['共享角色'],
          referenceVersionIds: [v.id],
        },
      ],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '素材操作 共享角色', exact: true }).click();
      await page.getByRole('menuitem', { name: '删除资产 共享角色', exact: true }).click();
      const confirmation = page.getByRole('alertdialog', { name: '确认操作', exact: true });
      await expect(confirmation).toContainText('删除「共享角色」');
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      await expect(confirmation).toHaveCount(0);
      await expect(page.locator('.asset-card').filter({ hasText: '共享角色' })).toHaveCount(1);
      await page.getByRole('button', { name: '素材操作 共享角色', exact: true }).click();
      await page.getByRole('menuitem', { name: '删除资产 共享角色', exact: true }).click();
      await expect(confirmation).toContainText('删除「共享角色」');
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(confirmation).toHaveCount(0);
      await expect(page.locator('.asset-card').filter({ hasText: '共享角色' })).toHaveCount(0);
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await expect(page.locator('.ea-editor')).toHaveCount(0);
      const localCard = page.locator('.ea-card').filter({ hasText: '本集角色' });
      await expect(
        localCard.getByRole('button', { name: '删除资产 本集角色', exact: true }),
      ).toBeVisible();
      await localCard.getByRole('button', { name: '删除资产 本集角色', exact: true }).click();
      await expect(confirmation).toContainText('删除本集资产「本集角色」');
      await confirmation.getByRole('button', { name: '确认', exact: true }).click();
      await expect(confirmation).toHaveCount(0);
      await expect(page.locator('.ea-card').filter({ hasText: '本集角色' })).toHaveCount(0);
      const w = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(w.assets.find((a) => a.id === local.id)?.deletedAt).toBeTruthy();
      expect(w.assetVersions.find((a) => a.id === v.id)).toBeTruthy();
      expect(w.segments[0].references[0].assetVersionId).toBe(v.id);
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      await page.getByRole('button', { name: '选择素材', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '选择分镜引用素材', exact: true });
      await expect(picker.getByText('已删除 · 保留当前引用', { exact: true })).toBeVisible();
      await picker.getByRole('button', { name: /v1 · 图1/ }).click();
      await expect(picker.getByText('已删除 · 保留当前引用', { exact: true })).toHaveCount(0);
      await picker.getByRole('button', { name: '完成选择', exact: true }).click();
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
    } finally {
      await app.close();
    }
  }));
