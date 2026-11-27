/**
 * 封面编辑器：添加文字和图片、属性面板改字号颜色、拖手柄旋转缩放、删除系列元素只在本集隐藏、
 * 设为系列默认、撤销重做、组合后一起拖动、导出 PNG（尺寸与像素）、图片丢失时不能导出。
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';
import { anchorCenter, dragFrom, elementCenter } from './helpers/cover-stage';
import { readPng } from './helpers/png';
import {
  emptyVideoCover,
  newImageElement,
  newTextElement,
  resolveCoverElements,
  type CoverTextElement,
} from '../../src/shared/cover';
import type { MediaFile, Project, Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const FOREST = resolve('tests/fixtures/visuals/forest.png');

async function open(fixture: Fixture): Promise<{ app: ElectronApplication; page: Page }> {
  const old = fixture.db.require<Video>('video', fixture.video.id);
  fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
  const app = await launchDesktop(fixture.root);
  const page = await app.firstWindow();
  await page.getByRole('button', { name: '发布视频', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__coverStage?.findOne('#headline')))
    .toBe(true);
  return { app, page };
}

const saved = (fixture: Fixture) => fixture.db.require<Video>('video', fixture.video.id).cover;

function episodeElement(fixture: Fixture, id: string) {
  return saved(fixture)?.elements?.find((element) => element.id === id);
}

async function clickElement(page: Page, id: string, modifiers: ('Shift' | 'Control')[] = []) {
  const center = await elementCenter(page, id);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(center.x, center.y);
  for (const key of modifiers) await page.keyboard.up(key);
}

/** 让焦点离开输入框，快捷键才作用于封面。 */
async function blurInputs(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test('添加文字并改字号颜色后保存', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await page.getByRole('tab', { name: '元素' }).click();
      await page.getByRole('button', { name: '添加文字' }).click();
      await page.getByLabel('内容', { exact: true }).fill('EP.12');
      await page.getByLabel('字号', { exact: true }).fill('140');
      await page.getByLabel('颜色', { exact: true }).fill('#ff0000');
      await expect
        .poll(() => {
          const element = saved(fixture)?.elements?.find(
            (item) => item.kind === 'text' && item.text === 'EP.12',
          ) as CoverTextElement | undefined;
          return element && [element.style.fontSize, element.style.fill];
        })
        .toEqual([140, '#ff0000']);
    } finally {
      await app.close();
    }
  }));

test('添加本地图片和项目素材图片', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: 'Leo',
      brief: '男孩',
    });
    const version = await fixture.assets.addVersion(asset.id, FOREST);
    const { app, page } = await open(fixture);
    try {
      const images = () =>
        (saved(fixture)?.elements ?? []).filter((element) => element.kind === 'image');
      await page.getByRole('tab', { name: '元素' }).click();
      await queueOpenDialog(app, { paths: [FOREST] });
      await page.getByRole('button', { name: '添加图片' }).click();
      await page.getByRole('menuitem', { name: '本地文件' }).click();
      await expect.poll(() => images().length).toBe(1);

      await page.getByRole('button', { name: '添加图片' }).click();
      await page.getByRole('menuitem', { name: '项目素材' }).click();
      await page.getByRole('button', { name: 'Leo', exact: true }).click();
      await expect.poll(() => images().length).toBe(2);
      expect(images()[1]).toMatchObject({ kind: 'image', fileId: version.fileId });
    } finally {
      await app.close();
    }
  }));

test('拖动变换手柄旋转和缩放', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await clickElement(page, 'headline');
      await dragFrom(page, await anchorCenter(page, 'rotater'), 120, 0);
      await expect
        .poll(() => Math.abs(episodeElement(fixture, 'headline')?.rotation ?? 0))
        .toBeGreaterThan(5);
      // 旋转后右下角手柄不一定在右下方：沿“中心 → 手柄”的方向往外拖才是放大。
      const center = await elementCenter(page, 'headline');
      const corner = await anchorCenter(page, 'bottom-right');
      const length = Math.hypot(corner.x - center.x, corner.y - center.y);
      await dragFrom(
        page,
        corner,
        ((corner.x - center.x) / length) * 60,
        ((corner.y - center.y) / length) * 60,
      );
      await expect
        .poll(() => episodeElement(fixture, 'headline')?.scaleX ?? 1)
        .toBeGreaterThan(1.05);
      const element = episodeElement(fixture, 'headline')!;
      expect(element.scaleX).toBeCloseTo(element.scaleY, 2);
    } finally {
      await app.close();
    }
  }));

test('删除系列元素选仅本集隐藏', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await clickElement(page, 'brand');
      await page.keyboard.press('Delete');
      await page.getByRole('button', { name: '仅本集隐藏' }).click();
      await expect.poll(() => saved(fixture)?.overrides?.brand?.hidden).toBe(true);
      const template = fixture.db.require<Project>('project', fixture.project.id).coverTemplate;
      expect(template?.elements?.some((element) => element.id === 'brand') ?? true).toBe(true);
    } finally {
      await app.close();
    }
  }));

test('设为系列默认后其他集跟随', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await clickElement(page, 'brand');
      await page.getByLabel('X', { exact: true }).fill('30');
      await expect.poll(() => saved(fixture)?.overrides?.brand?.x).toBeCloseTo(0.3);
      await page.getByRole('button', { name: '设为系列默认' }).click();
      await page.getByRole('button', { name: '确认' }).click();
      await expect
        .poll(() => {
          const template = fixture.db.require<Project>('project', fixture.project.id).coverTemplate;
          return template?.elements?.find((element) => element.id === 'brand')?.x;
        })
        .toBeCloseTo(0.3);
      await expect.poll(() => saved(fixture)?.overrides?.brand).toBeUndefined();
      // 另一集（没有本集调整）按模板显示。
      const template = fixture.db.require<Project>('project', fixture.project.id).coverTemplate!;
      const other = resolveCoverElements(template, emptyVideoCover(template, 'Other'));
      expect(other.find((item) => item.element.id === 'brand')?.element.x).toBeCloseTo(0.3);
    } finally {
      await app.close();
    }
  }));

test('撤销重做字号修改', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await clickElement(page, 'headline');
      const fontSize = () =>
        (episodeElement(fixture, 'headline') as CoverTextElement | undefined)?.style.fontSize;
      await expect.poll(fontSize).toBeGreaterThan(0);
      const original = fontSize();
      await page.getByLabel('字号', { exact: true }).fill('120');
      await expect.poll(fontSize).toBe(120);
      await blurInputs(page);
      await page.keyboard.press('Control+z');
      await expect.poll(fontSize).toBe(original);
      await page.keyboard.press('Control+Shift+z');
      await expect.poll(fontSize).toBe(120);
    } finally {
      await app.close();
    }
  }));

test('组合后一起拖动，一步撤销', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await clickElement(page, 'brand');
      await clickElement(page, 'headline', ['Shift']);
      await page.getByRole('button', { name: '组合', exact: true }).click();
      await expect.poll(() => saved(fixture)?.groups).toEqual([['brand', 'headline']]);
      const before = {
        brand: saved(fixture)?.overrides?.brand?.x,
        headline: episodeElement(fixture, 'headline')!.x,
      };
      await dragFrom(page, await elementCenter(page, 'headline'), 80, 0);
      await expect
        .poll(() => episodeElement(fixture, 'headline')!.x - before.headline)
        .toBeGreaterThan(0.02);
      const moved = episodeElement(fixture, 'headline')!.x - before.headline;
      expect(saved(fixture)?.overrides?.brand?.x).toBeDefined();
      await blurInputs(page);
      await page.keyboard.press('Control+z');
      await expect.poll(() => episodeElement(fixture, 'headline')!.x).toBeCloseTo(before.headline);
      expect(saved(fixture)?.overrides?.brand?.x).toBe(before.brand);
      expect(moved).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  }));

test('导出 PNG 尺寸正确且文字已绘制', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const { app, page } = await open(fixture);
    try {
      await page.getByRole('tab', { name: '元素' }).click();
      await page.getByRole('button', { name: '添加文字' }).click();
      await page.getByLabel('内容', { exact: true }).fill('TEST');
      await page.getByLabel('字号', { exact: true }).fill('200');
      // 白字白底、不描边不加阴影：中心像素无论落在字上还是底块上都是白色。
      await page.getByLabel('描边粗细', { exact: true }).fill('0');
      await page.getByLabel('阴影', { exact: true }).uncheck();
      await page.getByLabel('底块', { exact: true }).check();
      await page.getByLabel('底块颜色', { exact: true }).fill('#ffffff');
      await expect
        .poll(() =>
          (saved(fixture)?.elements ?? []).some(
            (element) => element.kind === 'text' && element.background?.fill === '#ffffff',
          ),
        )
        .toBe(true);
      for (const [label, width] of [
        [/导出 16:9/, 1920],
        [/导出 B 站 4:3/, 1440],
      ] as const) {
        const target = join(fixture.root, `cover-${width}.png`);
        await queueSaveDialog(app, { path: target });
        await page.getByRole('button', { name: '导出', exact: true }).click();
        await page.getByRole('menuitem', { name: label }).click();
        await expect.poll(() => existsSync(target), { timeout: 20000 }).toBe(true);
        const png = readPng(readFileSync(target));
        expect([png.width, png.height]).toEqual([width, 1080]);
        const [red, green, blue] = png.pixel(width / 2, 540);
        expect(Math.min(red, green, blue)).toBeGreaterThan(230);
      }
    } finally {
      await app.close();
    }
  }));

test('导出时图片加载失败抛错', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    // 封面里有一张图片，但它的文件在应用启动前就被删掉了（预览没有缓存过）。
    const file = await fixture.assets.media.importFile(FOREST);
    unlinkSync(join(file.root, file.relativePath));
    const old = fixture.db.require<Video>('video', fixture.video.id);
    const headline = {
      ...newTextElement({ text: '', font: 'Arial Black' }),
      id: 'headline',
      name: '本集标题',
      role: 'headline' as const,
    };
    fixture.db.put(
      'video',
      old.id,
      {
        ...old,
        cover: {
          ...emptyVideoCover({ defaultLayout: 'bottom' } as never, 'Leo'),
          elements: [headline, { ...newImageElement({ fileId: file.id, name: 'logo' }) }],
        },
      },
      old.revision,
    );
    const { app, page } = await open(fixture);
    try {
      await page.getByRole('button', { name: '导出', exact: true }).click();
      await page.getByRole('menuitem', { name: /导出 16:9/ }).click();
      await expect(page.getByText(/加载失败/).first()).toBeVisible();
    } finally {
      await app.close();
    }
  }));

test('移到系列后撤销不会让元素同时留在本集和系列', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await page.getByRole('tab', { name: '元素' }).click();
      await page.getByRole('button', { name: '添加文字' }).click();
      await page.getByLabel('内容', { exact: true }).fill('LOGO');
      const logoId = async () => {
        await expect
          .poll(() =>
            (saved(fixture)?.elements ?? []).some(
              (element) => element.kind === 'text' && element.text === 'LOGO',
            ),
          )
          .toBe(true);
        return saved(fixture)!.elements!.find(
          (element) => element.kind === 'text' && element.text === 'LOGO',
        )!.id;
      };
      const id = await logoId();
      await page.getByRole('button', { name: '移到系列' }).click();
      await page.getByRole('button', { name: '确认' }).click();
      await expect
        .poll(() =>
          fixture.db
            .require<Project>('project', fixture.project.id)
            .coverTemplate?.elements?.some((element) => element.id === id),
        )
        .toBe(true);
      await blurInputs(page);
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(1500);
      expect((saved(fixture)?.elements ?? []).some((element) => element.id === id)).toBe(false);
    } finally {
      await app.close();
    }
  }));

test('双击改字时只显示与画面同样式的输入框', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      const center = await elementCenter(page, 'headline');
      await page.mouse.dblclick(center.x, center.y);
      const editor = page.getByRole('textbox', { name: '编辑文字' });
      await expect(editor).toBeVisible();
      // 输入框盖在原文字的位置上（中心与原文字中心接近），并且在可见的画布范围内。
      const editorBox = (await editor.boundingBox())!;
      expect(Math.abs(editorBox.x + editorBox.width / 2 - center.x)).toBeLessThan(20);
      expect(Math.abs(editorBox.y + editorBox.height / 2 - center.y)).toBeLessThan(20);
      // 画布下方不再有操作条，层级在左侧列表调整。
      await expect(page.getByRole('button', { name: '上移一层' })).toHaveCount(0);
      // 原文字和变换框在编辑期间隐藏，不和输入框叠在一起。
      const canvasState = () =>
        page.evaluate(() => {
          const stage = (window as any).__coverStage;
          return {
            node: stage.findOne('#headline').visible(),
            transformer: stage.findOne('Transformer').visible(),
          };
        });
      expect(await canvasState()).toEqual({ node: false, transformer: false });
      // 输入框透明背景，字体和颜色与画布文字一致。
      const style = await editor.evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          background: computed.backgroundColor,
          color: computed.color,
          weight: computed.fontWeight,
        };
      });
      expect(style.background).toBe('rgba(0, 0, 0, 0)');
      expect(style.weight).toBe('900');
      expect(style.color).toBe('rgb(255, 225, 53)');
      await editor.fill('new title');
      await editor.press('Control+Enter');
      await expect.poll(() => saved(fixture)?.headline.text).toBe('NEW TITLE');
      expect(await canvasState()).toEqual({ node: true, transformer: true });
    } finally {
      await app.close();
    }
  }));

test('点选版式时画布上的文字跟着重新摆放', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      const headlineX = () =>
        page.evaluate(() => (window as any).__coverStage.findOne('#headline').x());
      const before = await headlineX();
      // 每个版式都带示意图，方便直观挑选。
      const layouts = page.getByRole('group', { name: '版式' });
      await expect(layouts.getByRole('img', { name: '底部横排示意图' })).toBeVisible();
      await expect(layouts.getByRole('img', { name: '左侧竖排示意图' })).toBeVisible();
      await expect(layouts.getByRole('img', { name: '右侧竖排示意图' })).toBeVisible();
      await expect(layouts.getByRole('img', { name: '顶部横排示意图' })).toBeVisible();
      await page
        .getByRole('group', { name: '版式' })
        .getByRole('button', { name: '左侧竖排' })
        .click();
      // 左侧竖排：本集标题移到画面左半边。
      await expect.poll(headlineX).toBeLessThan(before - 100);
      await expect.poll(() => saved(fixture)?.layout).toBe('left');
      // 右侧竖排：本集标题移到画面右半边。
      await layouts.getByRole('button', { name: '右侧竖排' }).click();
      await expect.poll(headlineX).toBeGreaterThan(960);
      await expect.poll(() => saved(fixture)?.layout).toBe('right');
      // 顶部横排：本集标题移到画面上半部分。
      const headlineY = () =>
        page.evaluate(() => (window as any).__coverStage.findOne('#headline').y());
      await layouts.getByRole('button', { name: '顶部横排' }).click();
      await expect.poll(headlineY).toBeLessThan(540);
      await expect.poll(() => saved(fixture)?.layout).toBe('top');
    } finally {
      await app.close();
    }
  }));

test('三栏底部对齐并贴近窗口底部，标题下没有分割线', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      // 窗口比内容高时，编辑区应撑到底部，而不是在下面留一大块空白。
      await page.setViewportSize({ width: 1500, height: 1200 });
      const layout = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const main = box('.main-workspace');
        const editor = box('.cover-editor');
        const heading = getComputedStyle(
          document.querySelector('.cover-workbench > .workbench-heading')!,
        );
        return {
          bottoms: ['.cover-sidebar', '.cover-publish', '.cover-properties'].map((item) =>
            Math.round(box(item).bottom),
          ),
          bottomGap: Math.round(main.bottom - editor.bottom),
          sideGap: Math.round(editor.left - main.left),
          border: heading.borderBottomWidth,
        };
      });
      expect(new Set(layout.bottoms).size).toBe(1);
      expect(Math.abs(layout.bottomGap - layout.sideGap)).toBeLessThanOrEqual(1);
      expect(layout.border).toBe('0px');
    } finally {
      await app.close();
    }
  }));

test('页面满屏不滚动，画布高度不超过中栏的三分之二', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      for (const size of [
        { width: 1500, height: 720 },
        { width: 1500, height: 800 },
        { width: 1500, height: 950 },
        { width: 1900, height: 1000 },
      ]) {
        await page.setViewportSize(size);
        // 调整窗口后画布要重新量尺寸并重画，轮询到稳定为止。
        await expect
          .poll(() =>
            page.evaluate(() => {
              const main = document.querySelector('.main-workspace')!;
              const center = document.querySelector('.cover-center')!.getBoundingClientRect();
              const stage = document.querySelector('.cover-stage canvas')!.getBoundingClientRect();
              const publish = document.querySelector('.cover-publish')!.getBoundingClientRect();
              return {
                scrolls: main.scrollHeight > main.clientHeight + 1,
                // 画布高度不超过中栏的 2/3。
                stageFits: stage.height <= (center.height * 2) / 3 + 1,
                // 标题与简介撑到中栏底部，内容没有被裁掉（复制简介按钮完整可见）。
                publishFills:
                  Math.abs(publish.bottom - center.bottom) <= 1 &&
                  document.querySelector('.cover-description-actions')!.getBoundingClientRect()
                    .bottom <= publish.bottom,
              };
            }),
          )
          .toEqual({ scrolls: false, stageFits: true, publishFills: true });
      }
    } finally {
      await app.close();
    }
  }));

test('双击编辑折行的粗描边文字，输入框与画布文字同样大小、同样折行', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await page.setViewportSize({ width: 1700, height: 1000 });
      await clickElement(page, 'brand');
      await page.getByLabel('内容', { exact: true }).fill('SLOW ENGLISH');
      await page.getByLabel('字号').fill('162');
      await page.getByLabel('最大宽度').fill('46');
      await page.getByLabel('描边粗细').fill('0.12');
      await page.getByRole('button', { name: '左对齐' }).click();
      await blurInputs(page);
      // 画布上折成两行。
      const nodeBox = () =>
        page.evaluate(() => {
          const stage = (window as any).__coverStage;
          const rect = stage.findOne('#brand').getClientRect();
          const box = stage.container().getBoundingClientRect();
          return {
            x: box.left + rect.x,
            y: box.top + rect.y,
            width: rect.width,
            height: rect.height,
          };
        });
      await expect.poll(async () => (await nodeBox()).height).toBeGreaterThan(150);
      const node = await nodeBox();
      await page.mouse.dblclick(node.x + node.width / 2, node.y + node.height / 2);
      const editor = page.getByRole('textbox', { name: '编辑文字' });
      await expect(editor).toBeVisible();
      const editorBox = (await editor.boundingBox())!;
      // 输入框与画布文字的框重合：同样宽、同样两行高，不会变成一整行溢出。
      expect(Math.abs(editorBox.x - node.x)).toBeLessThanOrEqual(4);
      expect(Math.abs(editorBox.width - node.width)).toBeLessThanOrEqual(4);
      expect(Math.abs(editorBox.height - node.height)).toBeLessThanOrEqual(6);
    } finally {
      await app.close();
    }
  }));

test('切到 B 站 4:3 时画布不比 16:9 更高，不挤占标题与简介', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await page.setViewportSize({ width: 1700, height: 1000 });
      const stageHeight = () =>
        page.evaluate(() =>
          Math.round(document.querySelector('.cover-stage canvas')!.getBoundingClientRect().height),
        );
      // 调整窗口后等画布按新尺寸重画完：16:9 时画布正好撑满外框宽度。
      await expect
        .poll(() =>
          page.evaluate(() => {
            const wrapper = document.querySelector('.cover-stage')!;
            const canvas = wrapper.querySelector('canvas')!.getBoundingClientRect();
            return Math.abs(canvas.width - wrapper.clientWidth) <= 2;
          }),
        )
        .toBe(true);
      const wide = await stageHeight();
      await page.getByRole('tab', { name: 'B 站 4:3' }).click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const canvas = document.querySelector('.cover-stage canvas')!.getBoundingClientRect();
            return Math.round((canvas.width / canvas.height) * 100);
          }),
        )
        .toBe(133);
      expect(Math.abs((await stageHeight()) - wide)).toBeLessThanOrEqual(2);
    } finally {
      await app.close();
    }
  }));

test('不提供视频号 4:3，切到视频号 3:4 后文字紧凑居中且拖动不跳位', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const { app, page } = await open(fixture);
    try {
      await expect(page.getByRole('tab', { name: '视频号 4:3' })).toHaveCount(0);
      await page.getByRole('button', { name: '导出', exact: true }).click();
      await expect(page.getByRole('menuitem', { name: /视频号 4:3/ })).toHaveCount(0);
      await expect(page.getByRole('menuitem', { name: /视频号 3:4/ })).toBeVisible();
      await page.keyboard.press('Escape');

      await page.getByRole('tab', { name: '视频号 3:4' }).click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const canvas = document.querySelector('.cover-stage canvas')!.getBoundingClientRect();
            return Math.round((canvas.width / canvas.height) * 100);
          }),
        )
        .toBe(75);

      const layout = await page.evaluate(() => {
        const stage = (window as any).__coverStage;
        const badge = stage.findOne('#badge');
        const brand = stage.findOne('#brand');
        const headline = stage.findOne('#headline');
        return {
          badgeTop: badge.y() - badge.offsetY(),
          brandX: brand.x(),
          brandY: brand.y(),
          headlineX: headline.x(),
          headlineY: headline.y(),
        };
      });
      // 3:4 画布为 1080×1440：底部横排居中、文字块在下半区紧凑排布、角标靠近顶部。
      expect(Math.abs(layout.headlineX - 540)).toBeLessThan(20);
      expect(layout.brandY).toBeGreaterThan(1000);
      expect(layout.headlineY - layout.brandY).toBeLessThan(200);
      expect(layout.badgeTop).toBeLessThan(70);

      // 拖动本集标题后稳定停留在新位置，不因坐标映射不一致产生跳位。
      const beforeX = layout.headlineX;
      await dragFrom(page, await elementCenter(page, 'headline'), 40, 0);
      await expect
        .poll(() => page.evaluate(() => (window as any).__coverStage.findOne('#headline').x()))
        .toBeGreaterThan(beforeX + 30);
    } finally {
      await app.close();
    }
  }));
