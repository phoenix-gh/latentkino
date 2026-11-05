import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

// 规划出的分镜段打开后，本段简述和镜头文字里的素材名每次出现都显示为引用标签，不是普通文字。
test('规划分镜后，本段简述和镜头文字里的素材名显示为 @ 引用标签', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.db.put(
      'video',
      fixture.video.id,
      { ...fixture.video, productionMode: 'storyboard' },
      fixture.video.revision,
    );
    const lili = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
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
      'plan-mentions',
      {
        videoId: fixture.video.id,
        stage: 'storyboard',
        status: 'pending_confirmation',
        dependencyIds: [],
        content: [
          {
            title: '森林小路 · 捡到金松果',
            description: '中景，栗栗蹲在路中央，栗栗身旁是金松果。',
            shots: [
              { start: 0, end: 2.5, text: '栗栗捧起金松果并停住。' },
              { start: 2.5, end: 3, text: '停住' },
            ],
            seconds: 3,
            assetNames: ['栗栗'],
          },
        ],
      },
      0,
      fixture.video.id,
    );
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      await page
        .getByRole('button', { name: /^编辑分镜 / })
        .first()
        .click();
      const description = page.getByLabel('本段简述', { exact: true });
      await expect(description.locator('.image-reference-mention')).toHaveCount(2);
      await expect(description.locator('.image-reference-mention').nth(1)).toContainText('栗栗');
      const motion = page.getByLabel('镜头 1 画面', { exact: true });
      await expect(motion.locator('.image-reference-mention')).toHaveCount(1);
    } finally {
      await application.close();
    }
  }));
