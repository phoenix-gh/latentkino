import { expect, test } from 'vitest';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import {
  setToolShotDuration,
  toolGenerationInput,
  toolGenerationSeconds,
  toolGenerationShots,
} from '../../src/features/h3-tool/shot-selection';
import { toolPrompt } from '../../src/features/h3-tool/references';
import { validateH3Input } from '../../src/features/h3-tool/rules';
import { emptyStoryboard } from '../../src/features/h3-tool/storyboard-state';

const input = {
  ...DEFAULT_H3_INPUT,
  prompt: '一段故事',
  seconds: 9,
  shots: [
    { id: 'one', start: 0, end: 3, text: '跳过动作', enabled: false },
    { id: 'two', start: 3, end: 5, text: '测试动作' },
    { id: 'three', start: 5, end: 9, text: '', enabled: false },
  ],
};

test('selected shots are rebased without changing duration, including sub-four-second shots', () => {
  const submitted = toolGenerationInput(input);
  expect(submitted.seconds).toBe(2);
  expect(submitted.shots).toEqual([{ id: 'two', start: 0, end: 2, text: '测试动作' }]);
  expect(input.shots[1].start).toBe(3);
  expect(toolPrompt(input)).toContain('00-02s：测试动作');
  expect(toolPrompt(input)).not.toContain('跳过动作');
  expect(() => validateH3Input(input)).not.toThrow();
});
test('all-disabled shots never fall back to generating the whole brief', () => {
  const stopped = { ...input, shots: input.shots.map((shot) => ({ ...shot, enabled: false })) };
  expect(() => validateH3Input(stopped)).toThrow('启用');
  expect(() => toolPrompt(stopped)).toThrow('启用');
});

test('editing a compacted timeline updates selected durations and preserves disabled durations', () => {
  const updated = setToolShotDuration(input.shots, 'two', 6);
  expect(updated.map((shot) => shot.end - shot.start)).toEqual([3, 6, 4]);
  expect(toolGenerationSeconds(updated, 13)).toBe(6);
  expect(toolGenerationShots(updated).map(({ start, end }) => [start, end])).toEqual([[0, 6]]);
  const restored = updated.map((shot) => ({ ...shot, enabled: true }));
  expect(toolGenerationShots(restored).map(({ start, end }) => [start, end])).toEqual([
    [0, 3],
    [3, 9],
    [9, 13],
  ]);
});

test('editing one disabled shot duration never changes the other shot durations', () => {
  const updated = setToolShotDuration(input.shots, 'one', 1);
  expect(updated.map((shot) => shot.end - shot.start)).toEqual([1, 2, 4]);
  expect(toolGenerationShots(updated).map(({ start, end }) => [start, end])).toEqual([[0, 2]]);
});
test('selected longer shots retain durations and old drafts default to enabled', () => {
  const selected = toolGenerationInput({
    ...input,
    shots: input.shots.map((shot) => ({ ...shot, enabled: shot.id !== 'one' })),
  });
  expect(selected.seconds).toBe(6);
  expect(selected.shots?.map(({ start, end }) => [start, end])).toEqual([
    [0, 2],
    [2, 6],
  ]);
  const legacy = {
    ...DEFAULT_H3_INPUT,
    prompt: '原有草稿',
    shots: [{ id: 'old', start: 0, end: 5, text: '原有镜头' }],
  };
  expect(toolGenerationInput(legacy)).toBe(legacy);
});

test('filtering a disabled last shot cannot resurrect its adopted tail frame during validation', () => {
  const storyboard = emptyStoryboard('session');
  storyboard.lastFrame.adopted = {
    id: 'tail',
    fileId: 'tail-file',
    name: '停用尾帧',
    signature: 'unused',
  };
  storyboard.lastFrame.role = 'last';
  const reference = {
    ...input,
    seconds: 11,
    shots: [
      { ...input.shots[0] },
      { ...input.shots[1], end: 7 },
      { ...input.shots[2], start: 7, end: 11 },
    ],
    mode: 'Reference' as const,
    storyboard,
    references: Array.from({ length: 9 }, (_, index) => ({
      fileId: `ref-${index}`,
      name: `参考${index}`,
      kind: 'image' as const,
    })),
  };
  expect(() => validateH3Input(reference)).not.toThrow();
  expect(() =>
    validateH3Input({
      ...reference,
      mode: 'FL2VA',
      firstFrame: { fileId: 'first', name: '首帧', kind: 'image' },
    }),
  ).toThrow('尾帧');
  expect(reference.storyboard.lastFrame.adopted?.fileId).toBe('tail-file');
});
