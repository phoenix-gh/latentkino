import { describe, expect, test } from 'vitest';
import { rulerLabel, rulerStepSeconds } from '../../src/features/editing/timeline-ruler';

describe('rulerStepSeconds', () => {
  test('缩放越小刻度标签间隔越大，相邻标签至少隔开 64px', () => {
    expect(rulerStepSeconds(80)).toBe(1);
    expect(rulerStepSeconds(64)).toBe(1);
    expect(rulerStepSeconds(40)).toBe(2);
    expect(rulerStepSeconds(20)).toBe(5);
    expect(rulerStepSeconds(5)).toBe(15);
    expect(rulerStepSeconds(0.5)).toBe(300);
  });
});

describe('rulerLabel', () => {
  test('按「分:秒」显示整秒刻度', () => {
    expect(rulerLabel(0)).toBe('00:00');
    expect(rulerLabel(5)).toBe('00:05');
    expect(rulerLabel(75)).toBe('01:15');
    expect(rulerLabel(600)).toBe('10:00');
  });
});
