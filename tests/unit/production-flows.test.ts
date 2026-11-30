import { describe, expect, test } from 'vitest';
import {
  flowPageStage,
  getProductionFlow,
  PRODUCTION_MODE_LABELS,
  usesBoardShots,
} from '../../src/shared/production-flows';

describe('getProductionFlow', () => {
  test('三种制作方式最后一步都是发布视频', () => {
    for (const productionMode of ['free', 'storyboard', 'continuous'] as const) {
      const flow = getProductionFlow({ productionMode });
      expect(flow.stages.at(-1)).toBe('cover');
      expect(flow.labels.at(-1)).toBe('发布视频');
    }
    expect(flowPageStage({ productionMode: 'free' }, 'cover')).toBe('cover');
  });

  test('自由创作只有素材、视频创作、成片剪辑、发布视频四步', () => {
    const flow = getProductionFlow({ productionMode: 'free' });
    expect(flow.stages).toEqual(['assets', 'storyboard', 'export', 'cover']);
    expect(flow.labels).toEqual(['素材', '视频创作', '成片剪辑', '发布视频']);
  });

  test('故事创作的分镜步骤改名为视频创作', () => {
    const flow = getProductionFlow({ productionMode: 'storyboard' });
    expect(flow.labels[flow.stages.indexOf('storyboard')]).toBe('视频创作');
  });
});

describe('flowPageStage', () => {
  test('自由创作没有脚本页，打开时落在视频创作', () => {
    for (const stage of ['brief', 'script', 'plan', 'review'] as const)
      expect(flowPageStage({ productionMode: 'free' }, stage)).toBe('storyboard');
    expect(flowPageStage({ productionMode: 'free' }, 'assets')).toBe('assets');
  });
});

test('制作方式显示名', () => {
  expect(PRODUCTION_MODE_LABELS).toEqual({
    free: '自由创作',
    storyboard: '故事创作',
    continuous: '持续镜头',
  });
});

test('故事创作和自由创作都按分镜段生产，持续镜头不是', () => {
  expect(usesBoardShots({ productionMode: 'free' })).toBe(true);
  expect(usesBoardShots({ productionMode: 'storyboard' })).toBe(true);
  expect(usesBoardShots({})).toBe(true);
  expect(usesBoardShots({ productionMode: 'continuous' })).toBe(false);
});

test('切换视频保持当前步骤时，持续镜头将脚本和视频创作映射到对应步骤', () => {
  expect(flowPageStage({ productionMode: 'continuous' }, 'script')).toBe('brief');
  expect(flowPageStage({ productionMode: 'continuous' }, 'storyboard')).toBe('plan');
  expect(flowPageStage({ productionMode: 'continuous' }, 'export')).toBe('export');
  expect(flowPageStage({ productionMode: 'continuous' }, 'cover')).toBe('cover');
});
