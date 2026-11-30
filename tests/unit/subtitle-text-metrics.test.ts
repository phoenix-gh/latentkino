import { expect, test } from 'vitest';
import { measureArialBoldWidth } from '../../src/features/editing/subtitle-text-metrics';
import { measureSubtitleLayouts } from '../../src/features/editing/subtitle-measure';

test('按 Arial 粗体字宽表估算一行宽度', () => {
  expect(measureArialBoldWidth(' ', 1000)).toBe(278);
  expect(measureArialBoldWidth('~', 1000)).toBe(584);
  expect(measureArialBoldWidth('W', 1000)).toBe(944);
  expect(measureArialBoldWidth('Hi!', 100)).toBeCloseTo(72.2 + 27.8 + 33.3);
  // 中日韩和全角字符按一个字号宽，其余未列出的字符按 0.6 个字号估算。
  expect(measureArialBoldWidth('中文，', 20)).toBe(60);
  expect(measureArialBoldWidth('é', 1000)).toBe(600);
  expect(measureArialBoldWidth('e\u0301', 1000)).toBe(556);
});

test('后台量字不访问 DOM，按最大宽度折行并取最宽一行', () => {
  const longLine = 'WWWW '.repeat(12).trim();
  const layouts = measureSubtitleLayouts(
    [
      { id: 'long', startUs: 0, endUs: 1, text: longLine },
      { id: 'blank', startUs: 0, endUs: 1, text: '  ' },
    ],
    undefined,
    { width: 640, height: 360 },
    undefined,
    measureArialBoldWidth,
  );
  expect(Object.keys(layouts)).toEqual(['long']);
  expect(layouts.long.rows.length).toBeGreaterThan(1);
  expect(layouts.long.rows.join(' ')).toBe(longLine);
  expect(layouts.long.width).toBeGreaterThan(0);
  expect(layouts.long.width).toBeLessThanOrEqual(640);
});
