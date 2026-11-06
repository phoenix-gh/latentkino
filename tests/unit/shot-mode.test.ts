import { expect, test } from 'vitest';
import {
  adoptedKeyframes,
  autoShotMode,
  shotModeIssue,
  shotModesFor,
  type ShotModeSource,
} from '../../src/features/storyboard/shot-mode';
import type { ShotBeat } from '../../src/features/storyboard/types';

function beat(id: string, keyframe?: Partial<NonNullable<ShotBeat['keyframe']>>): ShotBeat {
  return {
    id,
    start: 0,
    end: 1,
    text: '',
    ...(keyframe
      ? {
          keyframe: {
            assetId: `asset-${id}`,
            prompt: { zh: '', en: '' },
            isFirstFrame: false,
            ...keyframe,
          },
        }
      : {}),
  };
}

function source(shots: ShotBeat[], referenceVersionIds: string[] = []): ShotModeSource {
  return { shots, referenceVersionIds };
}

test('only an adopted first frame on Shot 1 uses first-frame generation', () => {
  const shot = source([beat('a', { adoptedVersionId: 'v1', isFirstFrame: true }), beat('b')]);
  expect(autoShotMode(shot, true)).toBe('I2VA');
  expect(adoptedKeyframes(shot)).toEqual([{ beatIndex: 0, versionId: 'v1', isFirstFrame: true }]);
});

test('a first frame plus reference assets uses reference generation', () => {
  const shot = source([beat('a', { adoptedVersionId: 'v1', isFirstFrame: true })], ['character']);
  expect(autoShotMode(shot, true)).toBe('Reference');
});

test('a later keyframe uses reference generation', () => {
  const shot = source([beat('a'), beat('b'), beat('c', { adoptedVersionId: 'v3' })]);
  expect(autoShotMode(shot, true)).toBe('Reference');
  expect(adoptedKeyframes(shot)).toEqual([{ beatIndex: 2, versionId: 'v3', isFirstFrame: false }]);
});

test('nothing to reference uses text generation', () => {
  expect(autoShotMode(source([beat('a')]), true)).toBe('T2VA');
});

test('unadopted keyframes are not submitted', () => {
  const shot = source([beat('a', { isFirstFrame: true }), beat('b', {})]);
  expect(adoptedKeyframes(shot)).toEqual([]);
  expect(autoShotMode(shot, true)).toBe('T2VA');
});

test('manual first-frame generation needs an adopted first frame on Shot 1', () => {
  expect(shotModeIssue('I2VA', source([beat('a', { adoptedVersionId: 'v1' })]))).toBe(
    '首帧生视频需要在 Shot 1 采用关键帧并设为首帧。',
  );
  expect(
    shotModeIssue('I2VA', source([beat('a', { adoptedVersionId: 'v1', isFirstFrame: true })])),
  ).toBeUndefined();
});

test('without reference support an adopted first frame still uses first-frame generation', () => {
  const shot = source(
    [
      beat('a', { adoptedVersionId: 'v1', isFirstFrame: true }),
      beat('b', { adoptedVersionId: 'v2' }),
    ],
    ['character'],
  );
  expect(autoShotMode(shot, false)).toBe('I2VA');
  expect(autoShotMode(source([beat('a', { adoptedVersionId: 'v1' })]), false)).toBe('T2VA');
});

test('首尾帧只对自由创作开放', () => {
  expect(shotModesFor('free')).toEqual(['T2VA', 'I2VA', 'FL2VA', 'Reference']);
  expect(shotModesFor('storyboard')).toEqual(['T2VA', 'I2VA', 'Reference']);
  expect(shotModesFor(undefined)).toEqual(['T2VA', 'I2VA', 'Reference']);
});

test('首尾帧需要 Shot 1 首帧和尾帧', () => {
  const withFirst: ShotModeSource = {
    referenceVersionIds: [],
    shots: [beat('a', { adoptedVersionId: 'first', isFirstFrame: true })],
  };
  expect(shotModeIssue('FL2VA', withFirst)).toBe('首尾帧生成需要 Shot 1 首帧和尾帧。');
  expect(
    shotModeIssue('FL2VA', { ...withFirst, lastFrame: { adoptedVersionId: 'last' } }),
  ).toBeUndefined();
  const onlyLast: ShotModeSource = {
    referenceVersionIds: [],
    shots: [beat('a')],
    lastFrame: { adoptedVersionId: 'last' },
  };
  expect(shotModeIssue('FL2VA', onlyLast)).toBe('首尾帧生成需要 Shot 1 首帧和尾帧。');
});

test('自动判断不会选首尾帧', () => {
  const shot: ShotModeSource = {
    referenceVersionIds: [],
    shots: [beat('a', { adoptedVersionId: 'first', isFirstFrame: true })],
    lastFrame: { adoptedVersionId: 'last' },
  };
  expect(autoShotMode(shot, false)).toBe('I2VA');
});
