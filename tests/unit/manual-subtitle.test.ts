import { expect, test } from 'vitest';
import { manualSubtitleRange } from '../../src/features/editing/subtitles';

test('手动字幕从播放头开始，默认两秒，遇到下一条字幕或片尾缩短', () => {
  expect(manualSubtitleRange([], 1000000, 10000000)).toEqual({ startUs: 1000000, endUs: 3000000 });
  expect(manualSubtitleRange([], 9000000, 10000000)).toEqual({ startUs: 9000000, endUs: 10000000 });
  expect(
    manualSubtitleRange(
      [{ id: 'next', startUs: 1500000, endUs: 2500000, text: '已有字幕' }],
      1000000,
      10000000,
    ),
  ).toEqual({ startUs: 1000000, endUs: 1500000 });
});

test('已有字幕占用当前位置、空隙过短或播放头到片尾时不创建重叠字幕', () => {
  const subtitles = [{ id: 'existing', startUs: 0, endUs: 1000000, text: '已有字幕' }];
  expect(manualSubtitleRange(subtitles, 500000, 10000000)).toBeUndefined();
  expect(manualSubtitleRange(subtitles, 1000000, 10000000)).toEqual({
    startUs: 1000000,
    endUs: 3000000,
  });
  expect(manualSubtitleRange([], 9900000, 10000000)).toBeUndefined();
  expect(manualSubtitleRange([], 10000000, 10000000)).toBeUndefined();
  expect(manualSubtitleRange([], 0, 0)).toBeUndefined();
});
