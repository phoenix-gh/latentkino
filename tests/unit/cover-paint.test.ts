/**
 * Konva 节点属性：元素与节点属性往返一致，旋转绕中心，斜切角度换成切变系数。
 */
import { describe, expect, test } from 'vitest';
import { newTextElement } from '../../src/shared/cover';
import { elementNodeAttrs, nodeAttrsToElement } from '../../src/features/cover/node-attrs';

describe('节点属性', () => {
  const frame = { width: 1440, height: 1080 };
  const element = {
    ...newTextElement({ text: 'A', font: 'Arial Black' }),
    x: 0.3,
    y: 0.6,
    rotation: 15,
    scaleX: 1.2,
    scaleY: 0.9,
  };

  test('节点属性往返', () => {
    const attrs = elementNodeAttrs({ width: 200, height: 100 }, element, frame);
    const back = nodeAttrsToElement(attrs, frame);
    expect(back.x).toBeCloseTo(0.3);
    expect(back.y).toBeCloseTo(0.6);
    expect(back.rotation).toBeCloseTo(15);
    expect(back.scaleX).toBeCloseTo(1.2);
    expect(back.scaleY).toBeCloseTo(0.9);
  });

  test('旋转绕中心', () => {
    const attrs = elementNodeAttrs({ width: 200, height: 100 }, element, frame);
    expect(attrs.offsetX).toBe(100);
    expect(attrs.offsetY).toBe(50);
    expect(attrs.x).toBeCloseTo(0.3 * 1440);
    expect(attrs.y).toBeCloseTo(0.6 * 1080);
  });

  test('斜切换成切变系数', () => {
    const attrs = elementNodeAttrs({ width: 10, height: 10 }, { ...element, skewX: 45 }, frame);
    expect(attrs.skewX).toBeCloseTo(1);
    expect(attrs.skewY).toBe(0);
  });
});
