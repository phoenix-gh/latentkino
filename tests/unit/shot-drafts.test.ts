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
