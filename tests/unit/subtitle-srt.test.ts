import { expect, test } from 'vitest';
import { buildSrt } from '../../src/features/editing/subtitles';

test('SRT 时间跨分钟和小时进位，保留中文及多行文本', () => {
  expect(
    buildSrt(
      [
        { id: 'hour', startUs: 3599999600, endUs: 3601500000, text: '中文\r\nSecond line' },
        { id: 'minute', startUs: 59999600, endUs: 60500000, text: 'Hello' },
        { id: 'empty', startUs: 0, endUs: 1000000, text: '  ' },
        { id: 'short', startUs: 1, endUs: 2, text: 'Too short after rounding' },
      ],
      3602000000,
    ),
  ).toBe(
    '1\n00:01:00,000 --> 00:01:00,500\nHello\n\n2\n01:00:00,000 --> 01:00:01,500\n中文\nSecond line\n',
  );
});
