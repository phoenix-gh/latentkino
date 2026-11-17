import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { launchDesktop } from './helpers/desktop';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function adoptVideo(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
  const adopted = await seedResult(f, segment.id, path);
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      title: '开场',
      adoptedResultId: adopted.id,
      adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
}

// 字幕每 0.5 秒一条，块边缘密集，拉伸图文时会一路经过可吸附的边缘。
const denseSubtitles = Array.from({ length: 16 }, (_, index) => ({
  id: `s${index}`,
  startUs: index * 500_000,
  endUs: index * 500_000 + 300_000,
  text: `Line ${index}`,
}));

test('时间轴：拉伸图文经过一排字幕边缘仍跟着鼠标；滚轮滚过头时刻度尺不越界', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    editor.save({
      ...editor.get(f.video.id).document,
      subtitles: denseSubtitles,
      graphics: [
        {
          id: 'g1',
          template: 'corner',
          lines: [{ id: 'l1', text: 'LATER', atUs: 0 }],
          track: 1,
          startUs: 0,
          endUs: 1_000_000,
        },
      ],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByLabel('时间轴缩放').fill('80');
      const block = page.locator('.edit-timeline-clip.graphic');
      await expect(block).toHaveCount(1);

      // 按住右边缘往右慢慢拉 400px（5 秒），途中经过十来个字幕边缘。
      const before = (await block.boundingBox())!;
      const startX = before.x + before.width - 3;
      const y = before.y + before.height / 2;
      await page.mouse.move(startX, y);
      await page.mouse.down();
      await page.mouse.move(startX + 400, y, { steps: 80 });
      const during = (await block.boundingBox())!;
      // 右边缘与鼠标的距离不超过吸附距离（8px）加一帧网格（80 / 24 ≈ 3.3px）。
      expect(Math.abs(during.x + during.width - (startX + 3 + 400))).toBeLessThanOrEqual(12);
      await page.mouse.up();
      // 拖动不会顺带选中块上的文字。
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');

      // 松手后图文停在松手的位置：约 6 秒长（原 1 秒 + 拉长的 5 秒）。
      const after = (await block.boundingBox())!;
      expect(Math.abs(after.width - during.width)).toBeLessThanOrEqual(1);

      // 从轨道空白处横扫过一排字幕块，同样不选中文字。
      const firstSubtitle = (await page
        .locator('.edit-timeline-clip.subtitle')
        .first()
        .boundingBox())!;
      await page.mouse.move(
        firstSubtitle.x + firstSubtitle.width + 4,
        firstSubtitle.y + firstSubtitle.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(firstSubtitle.x + 600, firstSubtitle.y + 10, { steps: 20 });
      await page.mouse.up();
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');

      // 普通滚轮把时间轴往右滚很多次，超过最右端后刻度尺和轨道仍对齐。放大让内容超出可视宽度。
      await page.getByLabel('时间轴缩放').fill('150');
      await page.locator('.edit-timeline-body').evaluate((body) => {
        for (let index = 0; index < 40; index++)
          body.dispatchEvent(
            new WheelEvent('wheel', { deltaY: 400, bubbles: true, cancelable: true }),
          );
      });
      await page.waitForTimeout(300);
      const offsets = await page.evaluate(() => {
        const area = document.querySelector(
          '.timeline-editor-edit-area .ReactVirtualized__Grid',
        ) as HTMLElement;
        const ruler = document.querySelector(
          '.timeline-editor-time-area .ReactVirtualized__Grid',
        ) as HTMLElement;
        return {
          area: area.scrollLeft,
          areaMax: area.scrollWidth - area.clientWidth,
          ruler: ruler.scrollLeft,
          labels: [...document.querySelectorAll('.timeline-editor-time-unit-scale')].map(
            (label) => label.getBoundingClientRect().left,
          ),
          rulerLeft: ruler.getBoundingClientRect().left,
        };
      });
      expect(offsets.area).toBeGreaterThan(0);
      expect(offsets.area).toBeLessThanOrEqual(offsets.areaMax);
      expect(offsets.ruler).toBe(offsets.area);
      // 刻度尺左侧四分之一以内仍有刻度标签。
      expect(offsets.labels.some((left) => left - offsets.rulerLeft < 300)).toBe(true);
    } finally {
      await app.close();
    }
  }));
