import { expect, test } from 'vitest';
import { DEFAULT_SPEC } from '../../src/shared/domain';
import {
  DEFAULT_CANVAS,
  outputFrame,
  videoRect,
  outputCanvasFilter,
} from '../../src/features/editing/output-canvas';

test('横屏制作画面在竖屏成片内等比居中，按剩余空间对齐到边缘', () => {
  const spec = DEFAULT_SPEC;
  const canvas = { ...DEFAULT_CANVAS, ratio: '9:16' as const };
  const frame = outputFrame({ spec, canvas });
  expect(frame).toMatchObject({ width: 1080, height: 1920, fps: spec.fps });
  expect(videoRect(spec, frame, canvas)).toEqual({ left: 0, top: 656, width: 1080, height: 608 });
  expect(videoRect(spec, frame, { ...canvas, scale: 0.5, x: 1, y: 1 })).toEqual({
    left: 540,
    top: 1616,
    width: 540,
    height: 304,
  });
});

test('竖屏转横屏和方形输出保留制作规格的长边', () => {
  const spec = { ...DEFAULT_SPEC, aspectRatio: '9:16', width: 720, height: 1280 };
  const frame = outputFrame({ spec, canvas: { ...DEFAULT_CANVAS, ratio: '16:9' } });
  expect(frame).toMatchObject({ width: 1280, height: 720 });
  expect(videoRect(spec, frame)).toEqual({ left: 438, top: 0, width: 406, height: 720 });
  expect(outputFrame({ spec, canvas: { ...DEFAULT_CANVAS, ratio: '1:1' } })).toMatchObject({
    width: 1280,
    height: 1280,
  });
  expect(outputFrame({ spec })).toBe(spec);
  expect(outputCanvasFilter({ spec })).toBe('');
});

test('放大溢出时先裁选中的区域，再缩放到画布内', () => {
  const spec = DEFAULT_SPEC;
  const canvas = { ratio: 'source' as const, scale: 2, x: 1, y: 0 };
  expect(outputCanvasFilter({ spec, canvas })).toBe('crop=960:540:960:0,scale=1920:1080,setsar=1');
});

test('奇数制作尺寸的旧预览保持原样，自定义画布使用可编码的偶数尺寸', () => {
  const spec = { ...DEFAULT_SPEC, width: 1919, height: 1079 };
  expect(videoRect(spec, outputFrame({ spec }))).toEqual({
    width: 1919,
    height: 1079,
    left: 0,
    top: 0,
  });
  const canvas = { ...DEFAULT_CANVAS, scale: 2 };
  expect(outputFrame({ spec, canvas })).toMatchObject({ width: 1920, height: 1080 });
});
