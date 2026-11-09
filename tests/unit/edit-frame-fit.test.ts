import { describe, expect, test } from 'vitest';
import { frameFit, frameFitFilter } from '../../src/features/editing/frame-fit';

const landscape = { width: 1920, height: 1080 };

describe('frameFit', () => {
  test('fills the frame when the source ratio is only slightly off', () => {
    // 生成模型常见的 1376×768（约 1.79:1）放进 16:9：铺满裁边，不留细黑边。
    expect(frameFit({ width: 1376, height: 768 }, landscape)).toBe('cover');
    expect(frameFit({ width: 1280, height: 720 }, landscape)).toBe('cover');
  });

  test('keeps the whole picture when the ratio differs a lot or is unknown', () => {
    expect(frameFit({ width: 1920, height: 1080 }, { width: 1080, height: 1920 })).toBe('contain');
    expect(frameFit({ width: 1440, height: 1080 }, landscape)).toBe('contain');
    expect(frameFit(undefined, landscape)).toBe('contain');
    expect(frameFit({ width: 0, height: 0 }, landscape)).toBe('contain');
  });

  test('export filter crops when filling and pads when keeping the whole picture', () => {
    expect(frameFitFilter('cover', 1920, 1080)).toBe(
      'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080',
    );
    expect(frameFitFilter('contain', 1920, 1080)).toBe(
      'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2',
    );
  });
});
