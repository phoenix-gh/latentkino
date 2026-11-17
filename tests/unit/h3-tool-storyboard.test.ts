import { expect, test } from 'vitest';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { activeToolMedia, validateH3Input } from '../../src/features/h3-tool/rules';
import { toolPrompt } from '../../src/features/h3-tool/references';
import {
  boardSignature,
  emptyStoryboard,
  storyboardTarget,
  adoptBoardVersion,
} from '../../src/features/h3-tool/storyboard-state';

const input = {
  ...DEFAULT_H3_INPUT,
  prompt: '开门后走进房间',
  seconds: 6,
  shots: [
    { id: 'shot-one', start: 0, end: 3, text: '开门' },
    { id: 'shot-two', start: 3, end: 6, text: '走进房间' },
  ],
  storyboard: emptyStoryboard('session'),
};

test('adopted grid is submitted after manual references with grid-only guidance', () => {
  const selected = {
    ...input,
    mode: 'Reference' as const,
    references: [{ fileId: 'character', name: '角色', kind: 'image' as const }],
  };
  const adopted = adoptBoardVersion(
    selected,
    { kind: 'grid' },
    {
      id: 'grid-v1',
      fileId: 'grid',
      name: '宫格故事板',
      signature: boardSignature(selected, { kind: 'grid' }),
    },
  );
  expect(activeToolMedia(adopted).map((media) => media.fileId)).toEqual(['character', 'grid']);
  expect(toolPrompt(adopted)).toContain('<Picture 2>');
  expect(toolPrompt(adopted)).toContain('不保留格线');
  expect(() =>
    validateH3Input({
      ...adopted,
      shots: [{ ...adopted.shots![0], text: '改变动作' }, adopted.shots![1]],
    }),
  ).not.toThrow();
});

test('keyframe roles satisfy first/last modes and remain in independent tool state', () => {
  const target = { kind: 'keyframe' as const, shotId: 'shot-one' };
  const version = {
    id: 'frame-v1',
    fileId: 'first',
    name: '镜头 1 关键帧',
    signature: boardSignature(input, target),
  };
  const adopted = adoptBoardVersion(input, target, version, 'first');
  expect(adopted.mode).toBe('I2VA');
  expect(activeToolMedia(adopted)[0].fileId).toBe('first');
  expect(() => validateH3Input(adopted)).not.toThrow();
  expect(storyboardTarget(adopted, target).adopted?.fileId).toBe('first');
});

test('deleted shots do not submit orphaned keyframes; changed text requires new adoption', () => {
  const target = { kind: 'keyframe' as const, shotId: 'shot-one' };
  const adopted = adoptBoardVersion({ ...input, mode: 'Reference' }, target, {
    id: 'v1',
    fileId: 'frame',
    name: '关键帧',
    signature: boardSignature(input, target),
  });
  expect(activeToolMedia({ ...adopted, shots: [input.shots[1]] })).toEqual([]);
  expect(() =>
    adoptBoardVersion(input, target, {
      id: 'old',
      fileId: 'frame',
      name: '旧图',
      signature: 'old',
    }),
  ).toThrow('内容');
});

test('disabled shots exclude their keyframes without invalidating the remaining adopted source', () => {
  const target = { kind: 'keyframe' as const, shotId: 'shot-one' };
  const adopted = adoptBoardVersion({ ...input, mode: 'Reference' }, target, {
    id: 'v1',
    fileId: 'frame',
    name: '停用镜头的图',
    signature: boardSignature(input, target),
  });
  const stopped = {
    ...adopted,
    seconds: 7,
    references: [{ fileId: 'base', name: '原始参考', kind: 'image' as const }],
    shots: adopted.shots!.map((shot) => ({
      ...shot,
      end: shot.id === 'shot-two' ? 7 : shot.end,
      enabled: shot.id !== 'shot-one',
    })),
  };
  expect(activeToolMedia(stopped).map((media) => media.fileId)).toEqual(['base']);
  expect(toolPrompt(stopped)).not.toContain('停用镜头的图');
  expect(() => validateH3Input(stopped)).not.toThrow();
});

test.each(['first', 'last'] as const)(
  'adopted %s frame remains usable after story and reference changes',
  (role) => {
    const target = { kind: 'keyframe' as const, shotId: 'shot-one' };
    const adopted = adoptBoardVersion(
      input,
      target,
      {
        id: 'selected-frame',
        fileId: 'selected-image',
        name: '已采用关键帧',
        signature: boardSignature(input, target),
      },
      role,
    );
    const changed = {
      ...adopted,
      prompt: '修改后的故事',
      aspectRatio: '9:16' as const,
      references: [{ fileId: 'new-reference', name: '新参考图', kind: 'image' as const }],
      shots: adopted.shots!.map((shot) => ({ ...shot, text: '修改后的动作' })),
    };
    expect(() => validateH3Input(changed)).not.toThrow();
    expect(activeToolMedia(changed).map((media) => media.fileId)).toContain('selected-image');
  },
);
