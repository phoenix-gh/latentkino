/**
 * Konva 节点属性：元素与节点属性往返一致，旋转绕中心，斜切角度换成切变系数，
 * 以及 3:4 竖版画幅下文字块保持紧凑纵向间距与水平居中。
 */
import { describe, expect, test } from 'vitest';
import {
  activeCoverForAspect,
  COVER_EXPORTS,
  coverFrameScale,
  coverImagePrompt,
  createPortraitPosterVariant,
  defaultCoverTemplate,
  emptyVideoCover,
  migrateCoverTemplate,
  migrateVideoCover,
  newTextElement,
  patchPortraitCover,
  type CoverMeasure,
} from '../../src/shared/cover';
import {
  collectTitleGroupIds,
  elementNodeAttrs,
  nodeAttrsToElement,
  nudgeElementPosition,
} from '../../src/features/cover/node-attrs';
import { prepareCoverElements } from '../../src/features/cover/paint';

const measure: CoverMeasure = (text, fontSize) => text.length * fontSize * 0.6;

describe('节点属性', () => {
  const frame = { width: 1440, height: 1080 };
  const element = {
    ...newTextElement({ text: 'A', font: 'Arial Black' }),
    x: 0.3,
    y: 0.6,
    rotation: 15,
    scaleX: 1.2,
    scaleY: 0.9,
  };

  test('节点属性往返', () => {
    const attrs = elementNodeAttrs({ width: 200, height: 100 }, element, frame);
    const back = nodeAttrsToElement(attrs, frame);
    expect(back.x).toBeCloseTo(0.3);
    expect(back.y).toBeCloseTo(0.6);
    expect(back.rotation).toBeCloseTo(15);
    expect(back.scaleX).toBeCloseTo(1.2);
    expect(back.scaleY).toBeCloseTo(0.9);
  });

  test('旋转绕中心', () => {
    const attrs = elementNodeAttrs({ width: 200, height: 100 }, element, frame);
    expect(attrs.offsetX).toBe(100);
    expect(attrs.offsetY).toBe(50);
    expect(attrs.x).toBeCloseTo(0.3 * 1440);
    expect(attrs.y).toBeCloseTo(0.6 * 1080);
  });

  test('斜切换成切变系数', () => {
    const attrs = elementNodeAttrs({ width: 10, height: 10 }, { ...element, skewX: 45 }, frame);
    expect(attrs.skewX).toBeCloseTo(1);
    expect(attrs.skewY).toBe(0);
  });

  test('3:4 竖版底部横排保持文字紧凑贴底、水平居中且角标贴顶，坐标往返一致', () => {
    const rawTemplate = defaultCoverTemplate('Hello, Wonder!');
    const template = migrateCoverTemplate(rawTemplate, measure);
    const cover = migrateVideoCover(
      {
        ...emptyVideoCover(rawTemplate, 'IS THAT RICE RAIN?'),
        layout: 'bottom',
      },
      rawTemplate,
      measure,
    );
    const wideFrame = COVER_EXPORTS.youtube;
    const portraitFrame = COVER_EXPORTS.wechatPortrait;
    const widePrepared = prepareCoverElements({
      template,
      cover,
      frame: wideFrame,
      measure,
      images: new Map(),
    });
    const portraitPrepared = prepareCoverElements({
      template,
      cover,
      frame: portraitFrame,
      measure,
      images: new Map(),
    });
    const byId = (list: typeof portraitPrepared, id: string) =>
      list.find((item) => item.element.id === id)!;

    const scale = coverFrameScale(portraitFrame);
    const wideBrand = byId(widePrepared, 'brand');
    const wideHeadline = byId(widePrepared, 'headline');
    const portraitSubtitle = byId(portraitPrepared, 'subtitle');
    const portraitBrand = byId(portraitPrepared, 'brand');
    const portraitHeadline = byId(portraitPrepared, 'headline');
    const portraitBadge = byId(portraitPrepared, 'badge');

    // 纵向中心距严格按 coverFrameScale 等比缩放，不再被 1440/1080 拉散。
    expect(portraitHeadline.attrs.y - portraitBrand.attrs.y).toBeCloseTo(
      (wideHeadline.attrs.y - wideBrand.attrs.y) * scale,
      1,
    );
    // 副标题与品牌标题紧贴在画面下半区，不浮到主体中央。
    expect(portraitSubtitle.attrs.y).toBeGreaterThan(portraitFrame.height * 0.72);
    // 底部横排在 3:4 中水平居中（补偿 16:9 为右下角时长区预留的偏左）。
    expect(portraitBrand.attrs.x).toBeCloseTo(portraitFrame.width * 0.5, 1);
    expect(portraitHeadline.attrs.x).toBeCloseTo(portraitFrame.width * 0.5, 1);
    // 角标贴近右上角而非向下漂移。
    const badgeTop = portraitBadge.attrs.y - portraitBadge.attrs.height / 2;
    expect(badgeTop).toBeGreaterThan(10);
    expect(badgeTop).toBeLessThan(60);

    // 所有元素在 3:4 下坐标往返与像素微调保持严格可逆。
    const frameContext = {
      layout: cover.layout,
      titleGroupIds: collectTitleGroupIds(template, cover),
    };
    for (const item of portraitPrepared) {
      const roundTrip = nodeAttrsToElement(item.attrs, portraitFrame, item.element, frameContext);
      expect(roundTrip.x).toBeCloseTo(item.element.x, 5);
      expect(roundTrip.y).toBeCloseTo(item.element.y, 5);
      const nudged = nudgeElementPosition(
        item.element,
        { dx: 12, dy: -18 },
        portraitFrame,
        frameContext,
      );
      const movedAttrs = elementNodeAttrs(
        { width: item.attrs.width, height: item.attrs.height },
        { ...item.element, ...nudged },
        portraitFrame,
        frameContext,
      );
      expect(movedAttrs.x - item.attrs.x).toBeCloseTo(12, 4);
      expect(movedAttrs.y - item.attrs.y).toBeCloseTo(-18, 4);
    }
  });

  test('3:4 竖版顶部横排贴顶且与右上角标不重叠，自定义独立元素留在画幅中心', () => {
    const rawTemplate = {
      ...defaultCoverTemplate('Hello, Wonder!'),
      defaultLayout: 'top' as const,
    };
    const template = migrateCoverTemplate(rawTemplate, measure);
    const custom = newTextElement({ text: 'CUSTOM', font: 'Arial Black', x: 0.5, y: 0.5 });
    const migratedCover = migrateVideoCover(
      {
        ...emptyVideoCover(rawTemplate, 'IS THAT RICE RAIN?'),
        layout: 'top',
      },
      rawTemplate,
      measure,
    );
    const cover = {
      ...migratedCover,
      elements: [...(migratedCover.elements ?? []), custom],
    };
    const portraitFrame = COVER_EXPORTS.wechatPortrait;
    const prepared = prepareCoverElements({
      template,
      cover,
      frame: portraitFrame,
      measure,
      images: new Map(),
    });
    const brand = prepared.find((item) => item.element.id === 'brand')!;
    const headline = prepared.find((item) => item.element.id === 'headline')!;
    const badge = prepared.find((item) => item.element.id === 'badge')!;
    const customItem = prepared.find((item) => item.element.id === custom.id)!;

    // 顶部横排整体紧贴顶部区域，不避让错位导致撞上右上角角标。
    expect(headline.attrs.y + headline.attrs.height / 2).toBeLessThan(portraitFrame.height * 0.35);
    expect(brand.attrs.x + brand.attrs.width / 2).toBeLessThan(
      badge.attrs.x - badge.attrs.width / 2,
    );
    // 非内置独立元素保持在画幅中央。
    expect(customItem.attrs.x).toBeCloseTo(portraitFrame.width * 0.5, 1);
    expect(customItem.attrs.y).toBeCloseTo(portraitFrame.height * 0.5, 1);
  });

  test('3:4 电影海报预设与独立方案：直接按 3:4 坐标定位且不改 16:9，生图提示词带竖版构图', () => {
    const rawTemplate = defaultCoverTemplate('Hello, Wonder!');
    const template = migrateCoverTemplate(rawTemplate, measure);
    const baseCover = migrateVideoCover(
      {
        ...emptyVideoCover(rawTemplate, 'IS THAT RICE RAIN?'),
        scene: '木摊前两个小伙伴展示木雕小鸟',
        layout: 'bottom',
      },
      rawTemplate,
      measure,
    );
    const poster = createPortraitPosterVariant(template, baseCover);
    const withPortrait = patchPortraitCover(
      { ...baseCover, portrait: poster },
      { headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] } },
    );

    // 16:9 保持原样，3:4 解析到独立海报方案。
    expect(activeCoverForAspect(withPortrait, '16:9').cover.headline.text).toBe(
      'IS THAT RICE RAIN?',
    );
    const portraitResolved = activeCoverForAspect(withPortrait, '3:4');
    expect(portraitResolved.isNativePortrait).toBe(true);
    expect(portraitResolved.cover.layout).toBe('top');
    expect(portraitResolved.cover.scrim?.position).toBe('top');
    expect(portraitResolved.cover.headline.text).toBe('请帮我留一会儿');

    const portraitFrame = COVER_EXPORTS.wechatPortrait;
    const prepared = prepareCoverElements({
      template,
      cover: portraitResolved.cover,
      frame: portraitFrame,
      measure,
      images: new Map(),
      nativePortrait: portraitResolved.isNativePortrait,
    });
    const headline = prepared.find((item) => item.element.id === 'headline')!;
    const badge = prepared.find((item) => item.element.id === 'badge')!;
    // 独立 3:4 坐标直接乘 1080×1440，居中在顶部海报区，胶囊角标半透明带边框。
    expect(headline.attrs.x).toBeCloseTo(portraitFrame.width * 0.5, 1);
    expect(headline.attrs.y).toBeCloseTo(portraitFrame.height * 0.215, 1);
    expect(badge.element.kind === 'text' && badge.element.background?.opacity).toBeCloseTo(0.45);
    expect(badge.element.kind === 'text' && badge.element.background?.borderWidth).toBe(2);

    const prompt = coverImagePrompt(template, portraitResolved.cover, '3:4');
    expect(prompt).toContain('竖版 3:4 海报构图');
    expect(prompt).toContain('木摊前两个小伙伴展示木雕小鸟');
  });
});
