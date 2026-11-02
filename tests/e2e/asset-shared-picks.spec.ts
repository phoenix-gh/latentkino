import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('重新提取时沿用的本集素材显示为沿用条目，确认后名称和设定不变、不多建副本', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    fixture.db.put(
      'asset',
      'episode-raccoons',
      {
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'character',
        name: '浣熊帮',
        brief: '四只浣熊',
        prompt: '浣熊',
      },
      0,
      fixture.project.id,
    );
    fixture.db.put(
      'stage',
      'episode-reuse-script',
      {
        videoId: fixture.video.id,
        stage: 'script',
        status: 'confirmed',
        content: '[00-02s] 森林小路 · 动作镜头\n画面：浣熊帮扑出灌木。',
      },
      0,
      fixture.video.id,
    );
    fixture.db.put(
      'stage',
      'episode-reuse-assets',
      {
        videoId: fixture.video.id,
        stage: 'assets',
        status: 'pending_confirmation',
        content: [{ sharedAssetId: 'episode-raccoons', name: '浣熊帮', type: 'character' }],
      },
      0,
      fixture.video.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      const reuse = page.getByRole('article', { name: '沿用本集素材 浣熊帮', exact: true });
      await expect(reuse).toContainText('本集角色 · 沿用，不改名');
      await page.getByRole('button', { name: '确认素材清单', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '处理同名资产' })).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: '编辑素材 浣熊帮', exact: true }),
      ).toBeVisible();
      const raccoons = await page.evaluate(async (videoId) => {
        const workspace = await window.studio.videos.get({ videoId });
        if (!workspace.ok) throw Error(workspace.error.message);
        return workspace.value.assets.filter((asset) => asset.type === 'character');
      }, fixture.video.id);
      expect(raccoons).toHaveLength(1);
      expect(raccoons[0]).toMatchObject({ id: 'episode-raccoons', brief: '四只浣熊' });
    } finally {
      await application.close();
    }
  }));

test('素材清单里选用的共享素材显示为关联条目，确认后不弹同名窗口并出现在本集素材中', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    const lili = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '栗栗',
      brief: '小刺猬',
      prompt: 'hedgehog',
    });
    const image = await fixture.assets.addVersion(
      lili.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    fixture.assets.save({ ...lili, adoptedVersionId: image.id });
    fixture.db.put(
      'stage',
      'episode-shared-pick-script',
      {
        videoId: fixture.video.id,
        stage: 'script',
        status: 'confirmed',
        content: '[00-02s] 森林小路 · 动作镜头\n画面：栗栗捧起金松果。',
      },
      0,
      fixture.video.id,
    );
    fixture.db.put(
      'stage',
      'episode-shared-pick',
      {
        videoId: fixture.video.id,
        stage: 'assets',
        status: 'pending_confirmation',
        content: [
          { sharedAssetId: lili.id, name: '栗栗', type: 'character' },
          { type: 'prop', name: '金松果', description: '发光的松果', prompt: 'pine cone' },
        ],
      },
      0,
      fixture.video.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      const pick = page.getByRole('article', { name: '选用共享素材 栗栗', exact: true });
      await expect(pick).toContainText('共享角色 · 确认后关联');
      await expect(pick.getByRole('img', { name: '栗栗' })).toBeVisible();
      // 选用条目不提供名称和描述编辑框。
      await expect(pick.getByRole('textbox')).toHaveCount(0);
      await page.getByRole('button', { name: '确认素材清单', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '处理同名资产' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '编辑素材 栗栗', exact: true })).toBeVisible();
      await expect(
        page.getByRole('button', { name: '编辑素材 金松果', exact: true }),
      ).toBeVisible();
      const copies = await page.evaluate(async (videoId) => {
        const workspace = await window.studio.videos.get({ videoId });
        if (!workspace.ok) throw Error(workspace.error.message);
        return workspace.value.assets.filter(
          (asset) => asset.videoId === videoId && asset.name === '栗栗',
        );
      }, fixture.video.id);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({ sourceAssetVersionId: image.id, brief: '小刺猬' });
    } finally {
      await application.close();
    }
  }));
