import { readSelectOptions } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { resolve } from 'node:path';
test('shared library and picker exclude temporary frames while video keeps its frame preview', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    let initial = '';
    for (const [type, name] of [
      ['character', '共享角色'],
      ['scene', '共享场景'],
      ['prop', '共享道具'],
      ['frame', '接续帧 124'],
      ['frame', '视频起始图'],
    ] as const) {
      const asset = f.assets.create({ projectId: f.project.id, type, name, description: '' }),
        version = await f.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
      if (name === '视频起始图') initial = version.id;
    }
    f.db.put(
      'video',
      f.video.id,
      {
        ...f.video,
        continuous: { ...f.video.continuous!, firstMode: 'I2VA', firstFrameVersionId: initial },
      },
      f.video.revision,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(3);
      await expect(page.getByRole('heading', { name: '接续帧 124', exact: true })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '视频起始图', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '新建素材', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      expect(
        (
          await readSelectOptions(
            page
              .getByRole('region', { name: '图片创作', exact: true })
              .getByLabel('类型', { exact: true }),
          )
        ).map((option) => option.value),
      ).not.toContain('frame');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await page.getByRole('button', { name: '创意开发', exact: true }).click();
      await page.locator('.creative-optional>summary').click();
      await expect(page.getByAltText('已选择的起始图')).toBeVisible();
      await page.getByRole('button', { name: '使用已有图片', exact: true }).click();
      await expect(page.locator('.picker-card')).toHaveCount(3);
      await expect(page.getByRole('button', { name: /接续帧 124/ })).toHaveCount(0);
      await page.getByRole('button', { name: '取消', exact: true }).click();
      const w = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(w.assetVersions).toHaveLength(5);
      expect(w.video.continuous?.firstFrameVersionId).toBe(initial);
    } finally {
      await app.close();
    }
  }));
