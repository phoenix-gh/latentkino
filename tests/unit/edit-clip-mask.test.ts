import { expect, test } from 'vitest';
import {
  MASK_DEFAULTS,
  maskBox,
  maskBackground,
  maskExpression,
  maskShapeKey,
  normalizeMask,
} from '../../src/features/editing/clip-mask';

const frame = { width: 1920, height: 1080 };

test('a circle is round in pixels: its height follows the frame aspect ratio', () => {
  const box = maskBox({ ...MASK_DEFAULTS.circle, centerX: 0.5, centerY: 0.5, width: 0.25 }, frame);
  expect(box).toEqual({ cx: 960, cy: 540, rx: 240, ry: 240 });
});

test('ellipse and rounded boxes use their own width and height', () => {
  const box = maskBox(
    { shape: 'ellipse', centerX: 0.25, centerY: 0.5, width: 0.5, height: 0.5, feather: 0.05 },
    frame,
  );
  expect(box).toEqual({ cx: 480, cy: 540, rx: 480, ry: 270 });
});

test('values are clamped to sensible ranges', () => {
  expect(
    normalizeMask({
      shape: 'rounded',
      centerX: 1.5,
      centerY: -1,
      width: 0,
      height: 3,
      feather: 1,
      radius: 2,
    }),
  ).toEqual({
    shape: 'rounded',
    centerX: 1,
    centerY: 0,
    width: 0.02,
    height: 1,
    feather: 0.5,
    radius: 0.5,
  });
});

test('the geq expression fades from 255 inside to 0 outside across the feather', () => {
  const circle = maskExpression({ ...MASK_DEFAULTS.circle, feather: 0.1 }, frame);
  expect(circle).toContain('clip(');
  expect(circle).toContain('255*');
  const rounded = maskExpression(MASK_DEFAULTS.rounded, frame);
  expect(rounded).toContain('hypot(');
  // 公式里不出现未替换的数值占位或 NaN。
  expect(`${circle}${rounded}`).not.toMatch(/NaN|undefined/);
});

test('the background colour is kept as upper-case hex, black is the default and is not stored', () => {
  const circle = MASK_DEFAULTS.circle;
  expect(normalizeMask({ ...circle, background: '#ff8800' }).background).toBe('#FF8800');
  expect(normalizeMask({ ...circle, background: '#000000' })).not.toHaveProperty('background');
  expect(normalizeMask({ ...circle, background: 'red' })).not.toHaveProperty('background');
  expect(maskBackground(circle)).toBe('#000000');
  // 只改底色不改形状：遮罩图的键不变，不用重新生成。
  expect(maskShapeKey({ ...circle, background: '#FFFFFF' })).toBe(maskShapeKey(circle));
});
