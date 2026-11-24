import { describe, expect, it, vi } from 'vitest';
import { createReplaceableRunner, type RunnerProcess } from '../../src/main/replaceable-runner';

function fakeRunner(name: string) {
  let finishIdle!: () => void;
  const idle = new Promise<void>((resolve) => (finishIdle = resolve));
  const runner = {
    name,
    ready: Promise.resolve(),
    request: vi.fn(async (method: string): Promise<unknown> =>
      method === '_shutdown' ? true : name,
    ),
    whenIdle: vi.fn(() => idle),
    close: vi.fn(),
    finishIdle,
  };
  return runner satisfies RunnerProcess & { name: string };
}

describe('可替换的后台任务进程', () => {
  it('正常退出在草稿回收完成后才启动关闭超时', async () => {
    vi.useFakeTimers();
    try {
      const runner = fakeRunner('runner');
      let finishCleanup!: () => void;
      const cleanup = new Promise<void>((resolve) => {
        finishCleanup = resolve;
      });
      runner.request.mockImplementation(async (method) =>
        method === '_editing.releaseWorkspaceDrafts' ? cleanup : true,
      );
      const host = createReplaceableRunner(() => runner, { shutdownTimeoutMs: 100 });
      const closing = host.shutdown();
      await vi.advanceTimersByTimeAsync(500);
      expect(runner.request).toHaveBeenCalledWith('_editing.releaseWorkspaceDrafts');
      expect(runner.close).not.toHaveBeenCalled();
      finishCleanup();
      await closing;
      expect(runner.request).toHaveBeenCalledWith('_shutdown');
      expect(runner.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('等待旧进程空闲时请求照常交给旧进程，切换期间的请求排队交给新进程', async () => {
    const runners: ReturnType<typeof fakeRunner>[] = [];
    let finishReady!: () => void;
    const replaceable = createReplaceableRunner(() => {
      const runner = fakeRunner(`runner-${runners.length + 1}`);
      if (runners.length === 1) runner.ready = new Promise((resolve) => (finishReady = resolve));
      runners.push(runner);
      return runner;
    });

    const replaced = replaceable.replace();
    // 旧进程还有请求在跑：界面的新请求不排队，继续由旧进程处理。
    expect(await replaceable.request('projects.list')).toBe('runner-1');
    expect(runners[0].close).not.toHaveBeenCalled();

    runners[0].finishIdle();
    await vi.waitFor(() => expect(runners).toHaveLength(2));
    expect(runners[0].request).toHaveBeenCalledWith('_shutdown');
    expect(runners[0].close).toHaveBeenCalledOnce();

    // 新进程就绪前到达的请求排队，就绪后交给新进程。
    const queued = replaceable.request('projects.list');
    finishReady();
    await replaced;
    expect(await queued).toBe('runner-2');
    expect(runners[1].request).toHaveBeenCalledWith('projects.list', undefined);
  });

  it('旧进程不响应关闭时按超时结束它，不卡住替换', async () => {
    vi.useFakeTimers();
    try {
      const first = fakeRunner('runner-1');
      first.request.mockImplementation(() => new Promise(() => {}));
      first.finishIdle();
      const second = fakeRunner('runner-2');
      const created = [first, second];
      const replaceable = createReplaceableRunner(() => created.shift()!, {
        shutdownTimeoutMs: 100,
      });
      const replaced = replaceable.replace();
      await vi.advanceTimersByTimeAsync(100);
      await replaced;
      expect(first.close).toHaveBeenCalledOnce();
      expect(created).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
