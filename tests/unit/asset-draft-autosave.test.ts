import { expect, test, vi } from 'vitest';
import type { AssetDraft, AssetEditableContent } from '../../src/shared/domain';
import { AssetDraftAutosaver } from '../../src/features/assets/draft-autosave';

const originalContent: AssetEditableContent = {
  name: '角色',
  type: 'character',
  brief: '正式描述',
  prompt: '正式提示词',
};

function draftRecord(content: AssetEditableContent, revision: number): AssetDraft {
  return {
    id: 'asset-draft:asset',
    assetId: 'asset',
    projectId: 'project',
    revision,
    createdAt: '2026-10-27T00:00:00.000Z',
    updatedAt: '2026-10-27T00:00:00.000Z',
    content,
  };
}

test('an automatic save does not immediately save edits made during its request', async () => {
  let finishSave: ((record: AssetDraft) => void) | undefined;
  const save = vi.fn(
    async (input: { expectedRevision: number; content: AssetEditableContent }) =>
      new Promise<AssetDraft>((resolve) => {
        finishSave = resolve;
      }),
  );
  const autosaver = new AssetDraftAutosaver({
    load: async () => draftRecord(originalContent, 0),
    save,
  });
  await autosaver.load();
  autosaver.update({ ...originalContent, prompt: '第一次输入' });
  const pending = autosaver.saveOnce();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  autosaver.update({ ...originalContent, prompt: '保存中继续输入' });
  finishSave!(draftRecord(save.mock.calls[0][0].content, 1));
  await pending;
  expect(save).toHaveBeenCalledTimes(1);
});

test('autosave serializes writes and flush waits for input typed during the first request', async () => {
  let finishFirstSave: ((record: AssetDraft) => void) | undefined;
  const save = vi.fn(async (input: { expectedRevision: number; content: AssetEditableContent }) => {
    if (input.expectedRevision === 0) {
      return new Promise<AssetDraft>((resolve) => {
        finishFirstSave = resolve;
      });
    }
    return draftRecord(input.content, input.expectedRevision + 1);
  });
  const onSaved = vi.fn();
  const autosaver = new AssetDraftAutosaver({
    load: async () => draftRecord(originalContent, 0),
    save,
    onSaved,
  });
  await autosaver.load();
  autosaver.update({ ...originalContent, prompt: '第一次输入' });
  const firstFlush = autosaver.flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  autosaver.update({ ...originalContent, prompt: '继续输入的新内容' });
  const secondFlush = autosaver.flush();
  expect(save).toHaveBeenCalledTimes(1);
  finishFirstSave!(draftRecord(save.mock.calls[0][0].content, 1));
  const saved = await secondFlush;
  await firstFlush;
  expect(saved.content.prompt).toBe('继续输入的新内容');
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toMatchObject({
    expectedRevision: 1,
    content: { prompt: '继续输入的新内容' },
  });
  expect(onSaved).toHaveBeenLastCalledWith(saved);
});

test('a failed save retains the latest input and revision for an explicit retry', async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error('保存失败'))
    .mockImplementationOnce(async (input) => draftRecord(input.content, 1));
  const autosaver = new AssetDraftAutosaver({
    load: async () => draftRecord(originalContent, 0),
    save,
  });
  await autosaver.load();
  autosaver.update({ ...originalContent, prompt: '' });
  await expect(autosaver.flush()).rejects.toThrow('保存失败');
  const saved = await autosaver.flush();
  expect(saved.content.prompt).toBe('');
  expect(save.mock.calls.map(([input]) => input.expectedRevision)).toEqual([0, 0]);
});

test('unchanged content does not create revisions and reload restores server-generated draft content', async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce(draftRecord(originalContent, 0))
    .mockResolvedValueOnce(draftRecord({ ...originalContent, design: 'AI 美术设定' }, 1));
  const save = vi.fn();
  const autosaver = new AssetDraftAutosaver({ load, save });
  await autosaver.load();
  autosaver.update({ ...originalContent });
  await autosaver.flush();
  expect(save).not.toHaveBeenCalled();
  expect((await autosaver.reload()).content.design).toBe('AI 美术设定');
  expect((await autosaver.flush()).revision).toBe(1);
  expect(save).not.toHaveBeenCalled();
});
