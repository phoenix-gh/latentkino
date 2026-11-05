/**
 * 分镜段视频版本按钮：只显示最近 3 个和已采用的版本，更早的版本从“历史”里查看。
 */
import { expect, test } from 'vitest';
import { visibleVideoVersions } from '../../src/features/storyboard/board-production';

const ids = Array.from({ length: 21 }, (_item, index) => `r${index + 1}`);

test('显示最近 3 个版本和已采用的版本，版本号按生成顺序', () => {
  expect(visibleVideoVersions(ids, 'r5')).toEqual([
    { id: 'r5', number: 5 },
    { id: 'r19', number: 19 },
    { id: 'r20', number: 20 },
    { id: 'r21', number: 21 },
  ]);
});

test('已采用的就在最近 3 个里，或者还没采用时，只显示最近 3 个', () => {
  expect(visibleVideoVersions(ids, 'r20').map((item) => item.number)).toEqual([19, 20, 21]);
  expect(visibleVideoVersions(ids, undefined).map((item) => item.number)).toEqual([19, 20, 21]);
});

test('版本不多时全部显示', () => {
  expect(visibleVideoVersions(['a', 'b'], undefined).map((item) => item.number)).toEqual([1, 2]);
});
