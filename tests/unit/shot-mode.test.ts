import { test, expect } from 'vitest';
import { autoShotMode, shotModeIssue } from '../../src/features/storyboard/shot-mode';

const gridShot = { adoptedVersionId: 'grid-v1', adoptedImageKind: 'grid' as const };

test('an adopted grid always generates by reference', () => {
  expect(autoShotMode({ ...gridShot, referenceVersionIds: [] }, false)).toBe('Reference');
  expect(autoShotMode({ ...gridShot, referenceVersionIds: ['actor'] }, true)).toBe('Reference');
  expect(autoShotMode({ adoptedVersionId: 'frame-v1', referenceVersionIds: [] }, true)).toBe(
    'I2VA',
  );
});

test('grid storyboards explain conflicting modes and missing reference support', () => {
  expect(shotModeIssue('I2VA', { ...gridShot, referenceVersionIds: [] })).toBe(
    '宫格故事板不能作为首帧，请改为参考生视频。',
  );
  expect(shotModeIssue('Reference', { ...gridShot, referenceVersionIds: [] }, false)).toBe(
    '宫格故事板需要支持参考生视频的模型。',
  );
  // 只有宫格、没有参考素材时，参考生视频仍有一张图可提交。
  expect(shotModeIssue('Reference', { ...gridShot, referenceVersionIds: [] })).toBeUndefined();
  expect(shotModeIssue('Reference', { referenceVersionIds: [] })).toBe(
    '参考生视频需要至少一个参考素材。',
  );
});
