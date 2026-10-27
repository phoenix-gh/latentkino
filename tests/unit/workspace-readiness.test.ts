import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceReadiness } from '../../src/main/workspace-readiness';

describe('workspace readiness deadline', () => {
  afterEach(() => vi.useRealTimers());

  it('reports a missing workspace entry even when its HTML loaded successfully', () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const readiness = createWorkspaceReadiness({ timeoutMs: 30000, onTimeout });
    readiness.start();
    vi.advanceTimersByTime(30000);
    expect(onTimeout).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(30000);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it('keeps a ready or explicitly failed page from being replaced by a late timeout', () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const readiness = createWorkspaceReadiness({ timeoutMs: 30000, onTimeout });
    readiness.start();
    vi.advanceTimersByTime(29000);
    readiness.complete();
    vi.advanceTimersByTime(30000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('gives a new navigation its own deadline and clears it on disposal', () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const readiness = createWorkspaceReadiness({ timeoutMs: 30000, onTimeout });
    readiness.start();
    vi.advanceTimersByTime(25000);
    readiness.start();
    vi.advanceTimersByTime(10000);
    expect(onTimeout).not.toHaveBeenCalled();
    readiness.dispose();
    vi.advanceTimersByTime(30000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
