import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceLoading } from '../../src/renderer/workspace-loading';

afterEach(() => vi.useRealTimers());

describe('workspace startup lifecycle', () => {
  it('reports an import failure once and prevents a late workspace from taking over', () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const loading = createWorkspaceLoading({ onFailure });

    loading.fail(new Error('504 Outdated Optimize Dep'));
    loading.complete();
    loading.fail(new Error('later failure'));
    vi.runAllTimers();

    expect(loading.signal.aborted).toBe(true);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      title: '工作台加载失败',
      message: '504 Outdated Optimize Dep',
    });
  });

  it('waits for an explicit render commitment before canceling the startup deadline', () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const loading = createWorkspaceLoading({ onFailure });

    vi.advanceTimersByTime(19999);
    expect(onFailure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(loading.signal.aborted).toBe(true);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      title: '工作台加载超时',
      message: '工作台未能完成加载，请重试。项目和设置仍保留。',
    });
  });

  it('leaves the committed workspace untouched after its original deadline', () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const loading = createWorkspaceLoading({ onFailure });

    loading.complete();
    vi.runAllTimers();
    loading.fail(new Error('a later runtime error'));

    expect(loading.signal.aborted).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('cleans up a disposed loader without displaying an error', () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const loading = createWorkspaceLoading({ onFailure });

    loading.dispose();
    vi.runAllTimers();

    expect(loading.signal.aborted).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
  });
});
