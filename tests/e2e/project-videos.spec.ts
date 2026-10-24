import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
test('project library shows real covers, compact cards, filters and resumes the correct stage', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const video = {
      ...f.video,
      title: '林间漫游 · 一个很长的视频名字也不应该撑开卡片布局',
      brief: '清晨，镜头穿过薄雾与树林。'.repeat(40),
      continuous: { ...f.video.continuous!, targetSeconds: 60 },
      stageStates: { brief: 'confirmed' as const },
    };
    f.db.put('video', video.id, video, video.revision);
    const segment = f.projects.workspace(video.id).segments[0],
      result = await seedResult(
        f,
        segment.id,
        await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      );
    f.db.put(
      'segment',
      segment.id,
      { ...segment, continuousPlanned: true, adoptedResultId: result.id },
      segment.revision,
    );
    f.projects.createVideo({
      projectId: f.project.id,
      title: '城市故事',
      brief: '雨夜的车站，两个陌生人的相遇。',
      productionMode: 'storyboard',
    });
    const finished = f.projects.createVideo({
        projectId: f.project.id,
        title: '海边日落',
        productionMode: 'continuous',
      }),
      finishedSegment = f.projects.workspace(finished.id).segments[0],
      range = { resultId: 'finished-result', inUs: 0, outUs: 5000000 };
    f.db.put(
      'segment',
      finishedSegment.id,
      {
        ...finishedSegment,
        continuousPlanned: true,
        adoptedResultId: range.resultId,
        adoptedSelection: range,
        continuityState: 'confirmed',
      },
      finishedSegment.revision,
    );
    f.db.put(
      'composition',
      'finished-export',
      {
        videoId: finished.id,
        resultIds: [range.resultId],
        items: [{ shotId: finishedSegment.shotId, segmentId: finishedSegment.id, ...range }],
        purpose: 'export',
        status: 'succeeded',
        confirmed: false,
        fileId: result.fileId,
        specSnapshot: finished.spec,
      },
      0,
      finished.id,
    );
    f.projects.createVideo({
      projectId: f.project.id,
      title: '晨间咖啡',
      productionMode: 'storyboard',
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频列表', exact: true }).click();
      const library = page.getByRole('region', { name: '项目视频库' });
      await expect(library.locator('.library-card')).toHaveCount(4);
      await expect(library.getByText('目标 60 秒', { exact: false })).toBeVisible();
      await expect(library.getByText('1 / 1 段已采用')).toHaveCount(2);
      await expect(library.getByText('制作已完成', { exact: true })).toBeVisible();
      await expect(library.getByRole('button', { name: '查看成片', exact: true })).toBeVisible();
      await expect
        .poll(() =>
          library
            .locator('.library-cover img')
            .evaluateAll((images) =>
              images.some((el) => (el as HTMLImageElement).naturalWidth > 0),
            ),
        )
        .toBe(true);
      for (const width of [1672, 1280, 900]) {
        await page.setViewportSize({ width, height: 950 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const heights = await library
          .locator('.library-card')
          .evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().height));
        expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(2);
        await page.screenshot({
          path: `docs/verification/screenshots/project-videos-${width}.png`,
        });
      }
      await page.getByRole('button', { name: '外观设置' }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: 'docs/verification/screenshots/project-videos-dark.png' });
      await library.getByLabel('筛选制作方式').selectOption('storyboard');
      await expect(library.locator('.library-card')).toHaveCount(2);
      await library.getByLabel('搜索视频').fill('不存在');
      await expect(library.getByText('没有找到匹配的视频')).toBeVisible();
      await library.getByRole('button', { name: '清除筛选' }).click();
      await expect(library.locator('.library-card')).toHaveCount(4);
      await library.getByLabel('搜索视频').fill('林间');
      await expect(library.locator('.library-card')).toHaveCount(1);
      await library.getByRole('button', { name: '继续制作' }).click();
      await expect(page.getByRole('heading', { name: '视频生成', exact: true })).toBeVisible();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
