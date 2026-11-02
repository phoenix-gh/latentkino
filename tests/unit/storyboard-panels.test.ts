import { test, expect } from 'vitest';
import { gridLayout, parseStoryboardPanels } from '../../src/features/storyboard/panels';

function failure(text: string, seconds: number) {
  const result = parseStoryboardPanels(text, seconds);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.reason;
}

test('parses timed lines with sfx, continuation and transition', () => {
  const result = parseStoryboardPanels(
    '分镜说明在时间线之前\n00-02s：推门\n音效：吱呀\n门外有光\n02-05.5s: 走进去\n衔接：下一段在门内',
    5.5,
  );
  expect(result).toEqual({
    ok: true,
    panels: [
      { index: 1, startSeconds: 0, endSeconds: 2, description: '推门\n门外有光', sfx: '吱呀' },
      { index: 2, startSeconds: 2, endSeconds: 5.5, description: '走进去' },
    ],
    rows: 1,
    cols: 2,
    transition: '下一段在门内',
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

test('rejects timelines that cannot become a grid', () => {
  expect(failure('随便写写', 5)).toContain('没有按“00-02s：画面”书写的镜头');
  expect(failure('00-01.5s：太短', 1.5)).toContain('第 1 格只有 1.5 秒');
  expect(failure('00-02s：一\n03-05s：二', 5)).toContain('第 2 格应从 2 秒开始');
  expect(failure('01-03s：一', 3)).toContain('第 1 格应从 0 秒开始');
  expect(failure('00-02s：一\n02-04s：二', 5)).toContain('时间线到 4 秒结束，分镜段时长为 5 秒');
});

test('剪辑保留是段落级的行，不并入最后一格的画面', () => {
  const result = parseStoryboardPanels('00-02s：推门\n02-04s：走进去\n剪辑保留：00.5-04s', 4);
  expect(result.ok && result.panels.at(-1)!.description).toBe('走进去');
});
