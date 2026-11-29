/**
 * 文字排版：字号按画面换算、本集标题强调色与自动缩小、普通文字按最大宽度换行、底块计入尺寸。
 */
import { describe, expect, test } from 'vitest';
import {
  coverFrameScale,
  coverRowText,
  headlineWords,
  layoutCoverText,
  newTextElement,
  PILL_BADGE_BACKGROUND,
  type CoverMeasure,
  type CoverTextElement,
} from '../../src/shared/cover';

const measure: CoverMeasure = (text, fontSize) => text.length * fontSize * 0.6;
const FRAME = { width: 1920, height: 1080 };

function text(extra: Partial<CoverTextElement> = {}): CoverTextElement {
  return { ...newTextElement({ text: 'HELLO', font: 'Arial Black' }), ...extra };
}

function rowWidth(row: { text: string }[], fontSize: number) {
  return measure(row.map((run) => run.text).join(' '), fontSize, text().style);
}

describe('文字排版', () => {
  test('字号按画面换算', () => {
    expect(coverFrameScale(FRAME)).toBe(1);
    expect(coverFrameScale({ width: 1440, height: 1080 })).toBe(0.75);
    expect(layoutCoverText({ element: text(), frame: FRAME, measure }).fontSize).toBe(96);
    expect(
      layoutCoverText({ element: text(), frame: { width: 1440, height: 1080 }, measure }).fontSize,
    ).toBe(72);
  });

  test('本集标题按词上强调色', () => {
    const element = text({ role: 'headline', emphasisFill: '#5CE1E6', maxWidth: 0.76 });
    const layout = layoutCoverText({
      element,
      headline: { text: 'LEO NEEDS OUT NOW!', emphasis: [3] },
      frame: FRAME,
      measure,
    });
    const runs = layout.rows.flat();
    expect(runs.find((run) => run.text === 'NOW!')?.color).toBe('#5CE1E6');
    expect(runs.find((run) => run.text === 'LEO')?.color).toBe(element.style.fill);
  });

  test('本集标题放不下两行时缩小', () => {
    const element = text({ role: 'headline', maxWidth: 0.46, emphasisFill: '#fff' });
    const layout = layoutCoverText({
      element,
      headline: {
        text: 'MAYA WHAT DID YOU MAKE WITH GRANDMA SWEATER THIS TIME AGAIN',
        emphasis: [],
      },
      frame: FRAME,
      measure,
    });
    expect(layout.rows.length).toBeLessThanOrEqual(2);
    for (const row of layout.rows)
      expect(rowWidth(row, layout.fontSize)).toBeLessThanOrEqual(0.46 * 1920);
    expect(layout.fontSize).toBeLessThan(96);
  });

  test('普通文字按最大宽度换行不缩小', () => {
    const layout = layoutCoverText({
      element: text({ text: 'THIS IS A VERY LONG LINE OF TEXT FOR THE COVER', maxWidth: 0.3 }),
      frame: FRAME,
      measure,
    });
    expect(layout.rows.length).toBeGreaterThan(1);
    expect(layout.fontSize).toBe(96);
  });

  test('普通文字按换行符分行', () => {
    const layout = layoutCoverText({ element: text({ text: 'A2\nLEVEL' }), frame: FRAME, measure });
    expect(layout.rows.map((row) => row.map((run) => run.text).join(' '))).toEqual(['A2', 'LEVEL']);
    // 高度为两行行高，再加上下两侧露在字外的描边（默认描边 0.08 倍字号）。
    expect(layout.height).toBeCloseTo(2 * 96 * 1.1 + 2 * 96 * 0.08);
  });

  test('空文字排版为零尺寸', () => {
    const layout = layoutCoverText({ element: text({ text: '  ' }), frame: FRAME, measure });
    expect(layout.rows).toEqual([]);
    expect(layout.width).toBe(0);
    expect(layout.height).toBe(0);
    const headline = layoutCoverText({
      element: text({ role: 'headline' }),
      headline: { text: ' ', emphasis: [] },
      frame: FRAME,
      measure,
    });
    expect(headline.width).toBe(0);
  });

  test('描边露在字外的部分计入尺寸，选中框能包住整段文字', () => {
    const thin = layoutCoverText({
      element: text({ style: { ...text().style, strokeWidth: 0 } }),
      frame: FRAME,
      measure,
    });
    const thick = layoutCoverText({
      element: text({ style: { ...text().style, strokeWidth: 0.12 } }),
      frame: FRAME,
      measure,
    });
    expect(thin.inset).toBe(0);
    expect(thick.inset).toBeCloseTo(96 * 0.12);
    expect(thick.width - thin.width).toBeCloseTo(2 * 96 * 0.12);
    expect(thick.height - thin.height).toBeCloseTo(2 * 96 * 0.12);
    // 底块内边距比描边宽时，描边落在底块里，尺寸不再加。
    const boxed = layoutCoverText({
      element: text({
        style: { ...text().style, strokeWidth: 0.12 },
        background: { fill: '#A855F7', radius: 10, padding: 20 },
      }),
      frame: FRAME,
      measure,
    });
    expect(boxed.inset).toBe(0);
  });

  test('底块计入尺寸', () => {
    const plain = layoutCoverText({ element: text(), frame: FRAME, measure });
    const boxed = layoutCoverText({
      element: text({ background: { fill: '#A855F7', radius: 10, padding: 20 } }),
      frame: FRAME,
      measure,
    });
    // 有底块时描边落在内边距里；与不含描边的文字尺寸相比正好多出两侧内边距。
    expect(boxed.width - (plain.width - 2 * plain.inset)).toBeCloseTo(40);
    expect(boxed.height - (plain.height - 2 * plain.inset)).toBeCloseTo(40);
  });

  test('中文标题按单字局部换色且字间不插空格，超宽时自动折行', () => {
    expect(headlineWords('请帮我留一会儿')).toEqual(['请', '帮', '我', '留', '一', '会', '儿']);
    const element = text({
      role: 'headline',
      emphasisFill: '#FFE45E',
      maxWidth: 0.9,
      style: { ...text().style, fill: '#FFFDF5', strokeWidth: 0 },
    });
    const layout = layoutCoverText({
      element,
      headline: { text: '请帮我留一会儿', emphasis: [3, 4, 5, 6] },
      frame: FRAME,
      measure,
    });
    expect(layout.rows.length).toBe(1);
    expect(coverRowText(layout.rows[0])).toBe('请帮我留一会儿');
    expect(layout.rows[0].slice(0, 3).every((run) => run.color === '#FFFDF5')).toBe(true);
    expect(layout.rows[0].slice(3).every((run) => run.color === '#FFE45E')).toBe(true);

    const wrapped = layoutCoverText({
      element: { ...element, maxWidth: 0.15 },
      headline: { text: '请帮我留一会儿', emphasis: [] },
      frame: FRAME,
      measure,
    });
    expect(wrapped.rows.length).toBe(2);
    expect(wrapped.rows.map(coverRowText).join('')).toBe('请帮我留一会儿');
  });

  test('胶囊底块的水平边距与边框粗细计入尺寸', () => {
    const plain = layoutCoverText({
      element: text({ text: '第10集', style: { ...text().style, strokeWidth: 0 } }),
      frame: FRAME,
      measure,
    });
    const pill = layoutCoverText({
      element: text({
        text: '第10集',
        style: { ...text().style, strokeWidth: 0 },
        background: { ...PILL_BADGE_BACKGROUND },
      }),
      frame: FRAME,
      measure,
    });
    expect(pill.padding).toBe(12);
    expect(pill.paddingX).toBe(30);
    expect(pill.width - plain.width).toBeCloseTo((30 + 2) * 2);
    expect(pill.height - plain.height).toBeCloseTo((12 + 2) * 2);
  });
});
