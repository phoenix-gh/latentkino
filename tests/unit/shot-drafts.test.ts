import { expect, test } from 'vitest';
import { mergeShotDrafts } from '../../src/features/storyboard/shot-drafts';
import type { BoardShot } from '../../src/features/storyboard/types';

function boardShot(id: string, patch: Partial<BoardShot> = {}): BoardShot {
  return {
    id,
    videoId: 'video',
    order: 0,
    title: id,
    description: '',
    shots: [{ id: 'b1', start: 0, end: 5, text: '' }],
    transition: '',
    ambience: '',
    seconds: 5,
    referenceVersionIds: [],
    active: true,
    revision: 1,
    ...patch,
  } as BoardShot;
}

const lastFrame = { assetId: 'last', prompt: { zh: '', en: '' }, isFirstFrame: false };

test('其他操作完成后重新读取分镜，本地未保存的尾帧提示词保留', () => {
  const base = [boardShot('a', { lastFrame })];
  const local = [
    boardShot('a', { lastFrame: { ...lastFrame, prompt: { zh: '刺猬回头', en: '' } } }),
  ];
  const fresh = [boardShot('a', { lastFrame, revision: 2 })];
  expect(mergeShotDrafts(fresh, base, local)[0].lastFrame?.prompt.zh).toBe('刺猬回头');
});

test('重新读取分镜时，本地改过的剪辑用途和插入点保留', () => {
  const base = [boardShot('a', { roll: 'b-roll', sourceLine: "I didn't mean to!" })];
  const local = [boardShot('a', { roll: 'b-roll', sourceLine: 'Oops!' })];
  const fresh = [boardShot('a', { roll: 'b-roll', sourceLine: "I didn't mean to!", revision: 2 })];
  expect(mergeShotDrafts(fresh, base, local)[0].sourceLine).toBe('Oops!');
  const switched = mergeShotDrafts(
    [boardShot('a', { revision: 2 })],
    [boardShot('a')],
    [boardShot('a', { roll: 'b-roll' })],
  );
  expect(switched[0].roll).toBe('b-roll');
});

test('后台移出的分镜段，本地没改过时从草稿里去掉', () => {
  const base = [boardShot('a'), boardShot('b')];
  const local = [boardShot('a'), boardShot('b')];
  const fresh = [boardShot('a', { revision: 2 })];
  expect(mergeShotDrafts(fresh, base, local).map((shot) => shot.id)).toEqual(['a']);
});
