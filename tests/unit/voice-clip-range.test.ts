import { expect, test } from 'vitest';
import { clipTotalSeconds } from '../../src/features/assets/voice-clip-range';

test('截取总时长向下取到 0.1 秒，默认终点不会超过实际时长', () => {
  expect(clipTotalSeconds(12.95)).toBe(12.9);
  expect(clipTotalSeconds(12.99)).toBe(12.9);
  expect(clipTotalSeconds(10)).toBe(10);
  for (let millis = 1; millis <= 100_000; millis += 7) {
    const seconds = millis / 1000;
    expect(clipTotalSeconds(seconds)).toBeLessThanOrEqual(seconds);
  }
});
