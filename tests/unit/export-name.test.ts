import { expect, test } from 'vitest';
import { segmentExportName } from '../../src/shared/export-name';

test('单段导出文件名去掉非法字符', () => {
  expect(segmentExportName('森林:奇遇', '开场/1')).toBe('森林奇遇-开场1.mp4');
  expect(segmentExportName(' ', '')).toBe('视频-片段.mp4');
  expect(segmentExportName('a*b?"<>|', ' 结尾 ')).toBe('ab-结尾.mp4');
});
