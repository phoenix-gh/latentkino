import { expect, test } from 'vitest';
import type { ModelConfig } from '../../src/shared/domain';
import { imageToolApiSize, imageToolSpec } from '../../src/features/h3-tool/image-options';

const model: ModelConfig = { id: 'image', name: 'Image', model: 'fixed-image', timeoutMs: 60000 };

test('固定尺寸模型匹配横竖幅，保留原有显式尺寸校验', () => {
  expect(imageToolApiSize(model, imageToolSpec('16:9', '1K'))).toBe('1536x1024');
  expect(imageToolApiSize(model, imageToolSpec('9:16', '4K'))).toBe('1024x1536');
  expect(imageToolApiSize(model, imageToolSpec('1:1', '2K'))).toBe('1024x1024');
});

test('优先比例，同一比例按最接近期望分辨率选择，不改变配置列表顺序', () => {
  const sizes = ['4096x2304', '1024x1024', '2048x1152', '1536x864'];
  const configured = { ...model, imageOptions: { sizes } };
  expect(imageToolApiSize(configured, imageToolSpec('16:9', '1K'))).toBe('1536x864');
  expect(imageToolApiSize(configured, imageToolSpec('16:9', '2K'))).toBe('2048x1152');
  expect(imageToolApiSize(configured, imageToolSpec('16:9', '4K'))).toBe('4096x2304');
  expect(sizes).toEqual(['4096x2304', '1024x1024', '2048x1152', '1536x864']);
});

test('仅支持 auto 的模型由模型决定尺寸', () => {
  expect(
    imageToolApiSize({ ...model, imageOptions: { sizes: ['auto'] } }, imageToolSpec('16:9', '4K')),
  ).toBe('auto');
});
