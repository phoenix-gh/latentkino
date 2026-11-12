/**
 * 封面编辑历史：连续同类修改合并为一步，撤销、重做，新修改清空重做。
 */
import { describe, expect, test } from 'vitest';
import { EditHistory } from '../../src/features/cover/edit-history';

describe('封面编辑历史', () => {
  test('撤销和重做', () => {
    const history = new EditHistory<string>();
    history.record('a', 'scene', 0);
    history.record('b', 'layout', 5000);
    expect(history.undo('c')).toBe('b');
    expect(history.undo('b')).toBe('a');
    expect(history.undo('a')).toBeUndefined();
    expect(history.redo('a')).toBe('b');
    expect(history.redo('b')).toBe('c');
    expect(history.redo('c')).toBeUndefined();
  });

  test('一秒内同一类修改合并为一步，换了类别或隔久了另起一步', () => {
    const history = new EditHistory<string>();
    history.record('a', 'scene', 0);
    history.record('ab', 'scene', 300);
    history.record('abc', 'scene', 600);
    history.record('abcd', 'layout', 700);
    history.record('abcde', 'layout', 2000);
    expect(history.undo('abcdef')).toBe('abcde');
    expect(history.undo('abcde')).toBe('abcd');
    expect(history.undo('abcd')).toBe('a');
    expect(history.canUndo).toBe(false);
  });

  test('开始新一组修改后不再与上一组合并', () => {
    const history = new EditHistory<string>();
    history.record('a', 'move', 0);
    history.breakGroup();
    history.record('b', 'move', 100);
    expect(history.undo('c')).toBe('b');
    expect(history.undo('b')).toBe('a');
  });

  test('新修改清空重做', () => {
    const history = new EditHistory<string>();
    history.record('a', 'scene', 0);
    history.undo('b');
    expect(history.canRedo).toBe(true);
    history.record('a', 'layout', 100);
    expect(history.canRedo).toBe(false);
  });

  test('撤销之后的修改另起一步', () => {
    const history = new EditHistory<string>();
    history.record('a', 'scene', 0);
    history.record('b', 'scene', 5000);
    history.undo('c');
    history.record('b', 'scene', 5100);
    expect(history.undo('x')).toBe('b');
    expect(history.undo('b')).toBe('a');
  });

  test('最多保留 100 步', () => {
    const history = new EditHistory<number>();
    for (let index = 0; index < 150; index += 1) history.record(index, `step-${index}`, index);
    let steps = 0;
    while (history.undo(-1) !== undefined) steps += 1;
    expect(steps).toBe(100);
  });

  test('清空历史后不能撤销也不能重做', () => {
    const history = new EditHistory<string>();
    history.record('a', 'scene', 0);
    history.undo('b');
    history.record('c', 'layout', 5000);
    history.clear();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
  });
});
