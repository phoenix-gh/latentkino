import { test, expect } from 'vitest';
import { gridLayout, panelsFromBeats } from '../../src/features/storyboard/panels';

const beat = (start: number, end: number, text: string) => ({ start, end, text });

function failure(beats: ReturnType<typeof beat>[], seconds: number) {
  const result = panelsFromBeats(beats, seconds);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.reason;
}

test('one beat becomes one panel', () => {
  const result = panelsFromBeats([beat(0, 2, '推门'), beat(2, 5.5, '走进去')], 5.5);
  expect(result).toEqual({
    ok: true,
    panels: [
      { index: 1, startSeconds: 0, endSeconds: 2, description: '推门' },
      { index: 2, startSeconds: 2, endSeconds: 5.5, description: '走进去' },
    ],
    rows: 1,
    cols: 2,
  });
});

test('grid layout follows the fixed table and falls back to a near square', () => {
  expect([4, 6, 8, 9, 10, 12, 5, 7].map(gridLayout)).toEqual([
    { rows: 2, cols: 2 },
    { rows: 2, cols: 3 },
    { rows: 2, cols: 4 },
    { rows: 3, cols: 3 },
    { rows: 2, cols: 5 },
    { rows: 3, cols: 4 },
    { rows: 2, cols: 3 },
    { rows: 3, cols: 3 },
  ]);
});

test('rejects beats that cannot become a grid', () => {
  expect(failure([], 5)).toContain('没有镜头');
  expect(failure([beat(0, 1.5, '太短')], 1.5)).toContain('第 1 格只有 1.5 秒');
  expect(failure([beat(0, 2, '一'), beat(3, 5, '二')], 5)).toContain('第 2 格应从 2 秒开始');
  expect(failure([beat(1, 3, '一')], 3)).toContain('第 1 格应从 0 秒开始');
  expect(failure([beat(0, 2, '一'), beat(2, 4, '二')], 5)).toContain(
    '时间线到 4 秒结束，分镜段时长为 5 秒',
  );
});
