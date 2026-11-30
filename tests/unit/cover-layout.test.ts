/**
 * 封面版式规则：默认模板、强调词着色、长标题缩字号、B 站比例重新排版和生图提示词。
 */
import { describe, expect, test } from 'vitest';
import {
  COVER_EXPORTS,
  COVER_LAYOUTS,
  coverImagePrompt,
  coverFileName,
  defaultCoverTemplate,
  emptyVideoCover,
  normalizeHeadline,
} from '../../src/shared/cover';
import {
  defaultLegacyTemplate,
  legacyCoverLayout as coverLayout,
  type CoverDrawText,
  type LegacyTextStyle as CoverTextStyle,
} from '../../src/shared/cover/legacy-layout';
import { formatImageAspectRatio } from '../../src/features/cover/platform-cover-rules';

const measure = (text: string, fontSize: number, _style: CoverTextStyle) =>
  text.length * fontSize * 0.6;

/** 文字块的包围盒：按与版式相同的测量函数估算。 */
function textBox(text: CoverDrawText) {
  const widths = text.rows.map((row) =>
    measure(row.map((run) => run.text).join(' '), text.fontSize, text.style),
  );
  const width = Math.max(...widths);
  const left = text.align === 'center' ? text.x - width / 2 : text.x;
  return {
    left,
    right: left + width,
    top: text.y,
    bottom: text.y + text.rows.length * text.fontSize * 1.1,
  };
}

function overlaps(
  first: { left: number; right: number; top: number; bottom: number },
  second: { left: number; right: number; top: number; bottom: number },
) {
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
}

/** 新模板类型带旧版排版字段：旧版式计算和新数据函数都能用。 */
function fullTemplate() {
  return { ...defaultCoverTemplate('Slow English'), ...defaultLegacyTemplate('Slow English') };
}

describe('封面版式', () => {
  test('默认模板取项目名', () => {
    expect(fullTemplate().brandText).toBe('SLOW ENGLISH');
  });

  test('强调词着色', () => {
    const template = fullTemplate();
    const cover = {
      ...emptyVideoCover(template, 'Leo'),
      headline: { text: 'LEO NEEDS OUT NOW!', emphasis: [3] },
    };
    const layout = coverLayout({ template, cover, frame: { width: 1920, height: 1080 }, measure });
    const headline = layout.texts.find((text) => text.role === 'headline')!;
    const runs = headline.rows.flat();
    expect(runs.find((run) => run.text === 'NOW!')?.color).toBe(template.headlineAccent);
    expect(runs.find((run) => run.text === 'LEO')?.color).toBe(template.headlineStyle.fill);
  });

  test('长标题缩字号且不压角标', () => {
    const template = fullTemplate();
    const longText = 'MAYA WHAT DID YOU MAKE WITH GRANDMA SWEATER THIS TIME AGAIN';
    const frame = { width: 1920, height: 1080 };
    for (const layoutId of ['bottom', 'left'] as const) {
      const cover = {
        ...emptyVideoCover(template, 'Maya'),
        layout: layoutId,
        headline: { text: longText, emphasis: [] },
      };
      const layout = coverLayout({ template, cover, frame, measure });
      const headline = layout.texts.find((text) => text.role === 'headline')!;
      expect(headline.rows.length).toBeLessThanOrEqual(2);
      const reserved = {
        left: frame.width * 0.82,
        right: frame.width,
        top: frame.height * 0.86,
        bottom: frame.height,
      };
      for (const text of layout.texts) {
        const box = textBox(text);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(frame.width);
        expect(box.bottom).toBeLessThanOrEqual(frame.height);
        if (text.role !== 'badge') expect(overlaps(box, reserved)).toBe(false);
        if (text.role !== 'badge' && layout.badge)
          expect(
            overlaps(box, {
              left: layout.badge.x,
              right: layout.badge.x + layout.badge.width,
              top: layout.badge.y,
              bottom: layout.badge.y + layout.badge.height,
            }),
          ).toBe(false);
      }
    }
  });

  test('B 站列表页封面为 4:3', () => {
    expect(COVER_EXPORTS.bilibili.width / COVER_EXPORTS.bilibili.height).toBeCloseTo(4 / 3);
  });

  test('视频号封面仅保留 3:4 竖版规格且排版不越界', () => {
    expect(Object.keys(COVER_EXPORTS)).toEqual(['youtube', 'bilibili', 'wechatPortrait']);
    expect(COVER_EXPORTS.wechatPortrait.width / COVER_EXPORTS.wechatPortrait.height).toBeCloseTo(
      3 / 4,
    );
    const template = fullTemplate();
    const cover = {
      ...emptyVideoCover(template, 'Leo'),
      headline: { text: 'LEO REFUSES TO EAT VEGGIES!', emphasis: [0] },
    };
    const frame = {
      width: COVER_EXPORTS.wechatPortrait.width,
      height: COVER_EXPORTS.wechatPortrait.height,
    };
    const layout = coverLayout({ template, cover, frame, measure });
    for (const text of layout.texts) {
      const box = textBox(text);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(frame.width);
    }
    expect(1920 * layout.background.scale).toBeGreaterThanOrEqual(frame.width - 0.5);
    expect(1080 * layout.background.scale).toBeGreaterThanOrEqual(frame.height - 0.5);
  });

  test('B 站比例重新排版', () => {
    const template = fullTemplate();
    const frame = { width: COVER_EXPORTS.bilibili.width, height: COVER_EXPORTS.bilibili.height };
    const cover = {
      ...emptyVideoCover(template, 'Leo'),
      headline: { text: 'LEO REFUSES TO EAT VEGGIES!', emphasis: [0] },
    };
    const layout = coverLayout({ template, cover, frame, measure });
    for (const text of layout.texts) {
      const box = textBox(text);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(frame.width);
    }
    expect(1920 * layout.background.scale).toBeGreaterThanOrEqual(frame.width - 0.5);
    expect(1080 * layout.background.scale).toBeGreaterThanOrEqual(frame.height - 0.5);
  });

  test('normalizeHeadline 去掉越界和重复下标', () => {
    expect(normalizeHeadline({ text: 'A B C', emphasis: [5, 1, 1, -1] }).emphasis).toEqual([1]);
  });

  test('生图提示词', () => {
    const template = fullTemplate();
    const prompt = coverImagePrompt(template, { scene: '奶奶举着破毛衣惊叫', layout: 'bottom' });
    expect(prompt).toContain(template.imageStyle);
    expect(prompt).toContain('奶奶举着破毛衣惊叫');
    expect(prompt).toContain(COVER_LAYOUTS.bottom.emptyArea);
    expect(prompt).toContain('不要出现任何文字');
  });

  test('导出文件名不含 Windows 非法字符', () => {
    for (const platform of ['youtube', 'bilibili', 'wechatPortrait'] as const) {
      const name = coverFileName('Leo: Who/Is "Behind" You?', platform);
      expect(name).not.toMatch(/[\\/:*?"<>|]/);
      expect(name).toContain('Leo');
    }
  });
});

describe('封面真实比例格式化', () => {
  test('精确比例直接约分展示', () => {
    expect(formatImageAspectRatio(1080, 1440)).toBe('3:4');
    expect(formatImageAspectRatio(1920, 1080)).toBe('16:9');
    expect(formatImageAspectRatio(1080, 1260)).toBe('6:7');
    expect(formatImageAspectRatio(1024, 1536)).toBe('2:3');
    expect(formatImageAspectRatio(896, 1152)).toBe('7:9');
  });

  test('生图模型像素对齐产生的近似比例归并到常见比例', () => {
    expect(formatImageAspectRatio(1024, 1365)).toBe('3:4');
    expect(formatImageAspectRatio(1376, 768)).toBe('≈16:9');
    expect(formatImageAspectRatio(896, 1200)).toBe('≈3:4');
  });

  test('非常规比例以小数比展示，非法尺寸返回空字符串', () => {
    expect(formatImageAspectRatio(1000, 1420)).toBe('1:1.42');
    expect(formatImageAspectRatio(1420, 1000)).toBe('1.42:1');
    expect(formatImageAspectRatio(0, 1080)).toBe('');
  });
});
