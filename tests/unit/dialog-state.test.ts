import { afterEach, describe, expect, test } from 'vitest';
import {
  cancelConfirmations,
  confirmAction,
  getConfirmation,
  hasUnsavedChanges,
  registerUnsavedChanges,
  resolveConfirmation,
  subscribeConfirmations,
} from '../../src/renderer/dialog-state';

afterEach(() => cancelConfirmations());

describe('application confirmation requests', () => {
  test('waits for an explicit result and shows queued requests in order', async () => {
    const first = confirmAction('放弃修改？');
    const firstRequest = getConfirmation()!;
    const second = confirmAction('删除模板？', { title: '删除模板', confirmLabel: '删除' });
    expect(getConfirmation()?.message).toBe('放弃修改？');
    resolveConfirmation(firstRequest.id, false);
    await expect(first).resolves.toBe(false);
    expect(getConfirmation()).toMatchObject({
      message: '删除模板？',
      title: '删除模板',
      confirmLabel: '删除',
    });
    // 已关闭弹窗的延迟事件不能确认后一个操作。
    resolveConfirmation(firstRequest.id, true);
    expect(getConfirmation()?.message).toBe('删除模板？');
    resolveConfirmation(getConfirmation()!.id, true);
    await expect(second).resolves.toBe(true);
    expect(getConfirmation()).toBeNull();
  });

  test('canceling the host resolves every pending request without accepting any action', async () => {
    const first = confirmAction('第一项');
    const second = confirmAction('第二项');
    cancelConfirmations();
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(getConfirmation()).toBeNull();
  });

  test('notifies the host when the active request changes and supports unsubscribe', () => {
    const messages: (string | undefined)[] = [];
    const unsubscribe = subscribeConfirmations(() => messages.push(getConfirmation()?.message));
    void confirmAction('待确认');
    resolveConfirmation(getConfirmation()!.id, false);
    unsubscribe();
    void confirmAction('不再监听');
    expect(messages).toEqual(['待确认', undefined]);
  });
});

test('unsaved registration checks the latest draft and removes only its own guard', () => {
  let dirty = false;
  const removeFirst = registerUnsavedChanges(() => dirty);
  const removeSecond = registerUnsavedChanges(() => true);
  expect(hasUnsavedChanges()).toBe(true);
  removeSecond();
  expect(hasUnsavedChanges()).toBe(false);
  dirty = true;
  expect(hasUnsavedChanges()).toBe(true);
  removeFirst();
  expect(hasUnsavedChanges()).toBe(false);
});
