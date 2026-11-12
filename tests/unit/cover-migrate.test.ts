/**
 * 旧数据迁移：按旧版式算出的每块位置与迁移后的元素中心误差不超过 1px，组合与调整带入，结果幂等。
 */
import { describe, expect, test } from 'vitest';
import {
  coverElementSize,
  defaultCoverTemplate,
  emptyVideoCover,
  layoutCoverText,
  migrateCoverTemplate,
  migrateVideoCover,
  resolveCoverElements,
  type CoverMeasure,
  type CoverTemplate,
  type CoverTextElement,
  type VideoCover,
} from '../../src/shared/cover';
import {
  defaultLegacyTemplate,
  legacyCoverLayout,
  type LegacyTextStyle,
} from '../../src/shared/cover/legacy-layout';

const measure: CoverMeasure = (text, fontSize) => text.length * fontSize * 0.6;
const legacyMeasure = (text: string, fontSize: number, _style: LegacyTextStyle) =>
  text.length * fontSize * 0.6;
const FRAME = { width: 1920, height: 1080 };

function legacyCover(layout: 'bottom' | 'left'): VideoCover {
  return {
    ...emptyVideoCover(defaultCoverTemplate('Slow English'), 'Leo'),
    layout,
    headline: { text: 'WHAT HAPPENED TO THE CAKE?', emphasis: [1] },
    headlineNudge: { x: 0.02, y: -0.01, scale: 1.1 },
    elementTransforms: { brand: { x: 0.05, y: 0, rotation: -8, scaleX: 1.1, scaleY: 1 } },
  };
}

/** 旧版式下每块的中心（含旧平移）。 */
function legacyCenters(template: CoverTemplate, cover: VideoCover) {
  const layout = legacyCoverLayout({
    template: { ...defaultLegacyTemplate(''), ...template } as never,
    cover: cover as never,
    frame: FRAME,
    measure: legacyMeasure,
  });
  return Object.fromEntries(
    Object.entries(layout.elements).map(([id, element]) => [
      id,
      {
        x: (element!.box.left + element!.box.right) / 2 + element!.transform.x * 1920,
        y: (element!.box.top + element!.box.bottom) / 2 + element!.transform.y * 1080,
        width: element!.box.right - element!.box.left,
      },
    ]),
  );
}

describe('旧数据迁移', () => {
  test('默认模板迁移出三个系列元素', () => {
    const template = migrateCoverTemplate(defaultCoverTemplate('Slow English'), measure);
    expect(template.elements?.map((element) => element.id)).toEqual(['brand', 'subtitle', 'badge']);
  });

  for (const layout of ['bottom', 'left'] as const) {
    test(`迁移前后每块位置误差不超过 1px（${layout}）`, () => {
      const rawTemplate = defaultCoverTemplate('Slow English');
      const raw = legacyCover(layout);
      const expected = legacyCenters(rawTemplate, raw);
      const template = migrateCoverTemplate(rawTemplate, measure);
      const cover = migrateVideoCover(raw, rawTemplate, measure);
      const resolved = resolveCoverElements(template, cover);
      for (const id of ['brand', 'subtitle', 'badge', 'headline']) {
        const element = resolved.find((item) => item.element.id === id)!.element;
        expect(Math.abs(element.x * 1920 - expected[id].x), id).toBeLessThanOrEqual(1);
        expect(Math.abs(element.y * 1080 - expected[id].y), id).toBeLessThanOrEqual(1);
      }
      const headline = resolved.find((item) => item.element.id === 'headline')!.element;
      // 尺寸含两侧露在字外的描边；去掉描边后与旧版文字宽度一致（中心不变，字的位置不变）。
      const size = layoutCoverText({
        element: headline as CoverTextElement,
        headline: cover.headline,
        frame: FRAME,
        measure,
      });
      expect(Math.abs(size.width - 2 * size.inset - expected.headline.width)).toBeLessThanOrEqual(
        1,
      );
      const badge = resolved.find((item) => item.element.id === 'badge')!.element;
      expect(
        Math.abs(
          coverElementSize({ element: badge, frame: FRAME, measure }).width - expected.badge.width,
        ),
      ).toBeLessThanOrEqual(1);
    });
  }

  test('旧组合与系列调整带入', () => {
    const rawTemplate = defaultCoverTemplate('Slow English');
    const cover = migrateVideoCover(
      { ...legacyCover('bottom'), groups: [['brand', 'headline']] },
      rawTemplate,
      measure,
    );
    expect(cover.groups).toEqual([['brand', 'headline']]);
    expect(cover.overrides?.brand?.rotation).toBe(-8);
    expect(cover.headlineNudge).toBeUndefined();
    expect(cover.elementTransforms).toBeUndefined();
  });

  test('已有 elements 时原样返回', () => {
    const rawTemplate = defaultCoverTemplate('Slow English');
    const template = migrateCoverTemplate(rawTemplate, measure);
    const cover = migrateVideoCover(legacyCover('left'), rawTemplate, measure);
    expect(migrateCoverTemplate(template, measure)).toEqual(template);
    expect(migrateVideoCover(cover, template, measure)).toEqual(cover);
  });

  test('简介字段保留', () => {
    const raw = {
      ...legacyCover('bottom'),
      publishTexts: { en: { title: 'T', description: 'D' } },
    };
    expect(migrateVideoCover(raw, defaultCoverTemplate('X'), measure).publishTexts).toEqual(
      raw.publishTexts,
    );
  });

  test('模板已是元素格式且用户改过系列默认时，旧封面不把系列元素钉回旧位置', () => {
    const rawTemplate = defaultCoverTemplate('Slow English');
    const migrated = migrateCoverTemplate(rawTemplate, measure);
    const moved: CoverTemplate = {
      ...rawTemplate,
      elements: migrated.elements!.map((element) =>
        element.id === 'brand' ? { ...element, x: 0.3 } : element,
      ),
    };
    const cover = migrateVideoCover(
      { ...legacyCover('bottom'), headlineNudge: undefined, elementTransforms: undefined },
      moved,
      measure,
    );
    expect(cover.overrides?.brand).toBeUndefined();
    const brand = resolveCoverElements(moved, cover).find((item) => item.element.id === 'brand')!;
    expect(brand.element.x).toBe(0.3);
  });
});
