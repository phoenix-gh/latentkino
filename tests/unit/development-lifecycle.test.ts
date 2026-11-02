import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createDevelopmentLifecycle,
  requestApplicationClose,
} from '../../scripts/development/lifecycle.mjs';

class ApplicationProcess extends EventEmitter {
  pid: number;
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  send = vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
    callback?.(null);
    return true;
  });
  kill = vi.fn();

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  finishExit(code = 0) {
    this.exitCode = code;
    this.connected = false;
    this.emit('exit', code, null);
  }

  answerClose(accepted: boolean) {
    const request = this.send.mock.calls.at(-1)?.[0] as { requestId: string };
    this.emit('message', {
      type: 'mk-studio:development',
      action: 'close-result',
      requestId: request.requestId,
      accepted,
    });
  }
}

function createFixture() {
  const applications: ApplicationProcess[] = [];
  const runtimes: any[] = [];
  const onStopped = vi.fn();
  const createRuntime = vi.fn((callbacks: any) => {
    const runtime = {
      rendererUrl: 'http://127.0.0.1:5199/',
      initialize: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      launchApplication: vi.fn(() => {
        const application = new ApplicationProcess(40000 + applications.length);
        applications.push(application);
        return application;
      }),
      callbacks,
    };
    runtimes.push(runtime);
    return runtime;
  });
  const lifecycle = createDevelopmentLifecycle({ createRuntime, onStopped, debounceMs: 1 });
  return { applications, runtimes, createRuntime, lifecycle, onStopped };
}

describe('development application lifecycle', () => {
  it('serializes a stop requested while the initial runtime is still starting', async () => {
    const fixture = createFixture();
    let finishInitialization!: () => void;
    fixture.createRuntime.mockImplementationOnce((callbacks: any) => {
      const runtime = {
        rendererUrl: 'http://127.0.0.1:5199/',
        initialize: vi.fn(() => new Promise<void>((resolve) => (finishInitialization = resolve))),
        close: vi.fn(async () => {}),
        launchApplication: vi.fn(),
        callbacks,
      };
      fixture.runtimes.push(runtime);
      return runtime as any;
    });
    const started = fixture.lifecycle.start();
    void started.catch(() => {});
    const stopped = fixture.lifecycle.requestStop();
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(fixture.runtimes[0].close).not.toHaveBeenCalled();
    } finally {
      finishInitialization();
    }
    await started;
    await expect(stopped).resolves.toMatchObject({ accepted: true });
    expect(fixture.runtimes[0].launchApplication).not.toHaveBeenCalled();
    expect(fixture.runtimes[0].close).toHaveBeenCalledOnce();
    expect(fixture.lifecycle.getStatus().phase).toBe('stopped');
  });

  it('retains the running application and runtime when its close confirmation is cancelled', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    const restarted = fixture.lifecycle.requestRestart({ full: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    application.answerClose(false);
    await expect(restarted).resolves.toMatchObject({ accepted: false });
    expect(fixture.applications).toHaveLength(1);
    expect(fixture.runtimes[0].close).not.toHaveBeenCalled();
    expect(application.kill).not.toHaveBeenCalled();
    expect(fixture.lifecycle.getStatus().phase).toBe('running');
  });

  it('waits for the old application to actually exit before launching updated code', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    const restarted = fixture.lifecycle.requestRestart();
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    application.answerClose(true);
    await Promise.resolve();
    expect(fixture.applications).toHaveLength(1);
    application.finishExit();
    await expect(restarted).resolves.toMatchObject({ accepted: true });
    expect(fixture.applications).toHaveLength(2);
    expect(fixture.runtimes).toHaveLength(1);
    expect(application.kill).not.toHaveBeenCalled();
  });

  it('coalesces rebuilds while awaiting one close confirmation', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildComplete('main');
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner');
    application.answerClose(true);
    application.finishExit();
    await vi.waitFor(() => expect(fixture.applications).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.applications[1].send).not.toHaveBeenCalled();
  });

  it('does not close a working application while another target has a failed build', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildError('main', new Error('invalid source'));
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.applications[0].send).not.toHaveBeenCalled();
    expect(fixture.lifecycle.getStatus().lastError).toContain('invalid source');
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildComplete('main');
    await vi.waitFor(() => expect(fixture.applications[0].send).toHaveBeenCalledOnce());
    fixture.applications[0].answerClose(false);
  });

  it('does not repeat a cancelled confirmation when an already-running build finishes later', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildComplete('main');
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    application.answerClose(false);
    await vi.waitFor(() => expect(fixture.lifecycle.getStatus().phase).toBe('running'));
    fixture.runtimes[0].callbacks.onBuildComplete('runner');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(application.send).toHaveBeenCalledOnce();
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner');
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledTimes(2));
    application.answerClose(false);
  });

  it('recreates the full runtime only after a confirmed application exit', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    const restarted = fixture.lifecycle.requestRestart({ full: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    application.answerClose(true);
    expect(fixture.runtimes[0].close).not.toHaveBeenCalled();
    application.finishExit();
    await restarted;
    expect(fixture.runtimes[0].close).toHaveBeenCalledOnce();
    expect(fixture.runtimes).toHaveLength(2);
    expect(fixture.createRuntime.mock.calls[1][0].forceDependencies).toBe(true);
  });

  it('allows a stop request to replace a pending restart without showing a second confirmation', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    const restarted = fixture.lifecycle.requestRestart();
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    const stopped = fixture.lifecycle.requestStop();
    application.answerClose(true);
    application.finishExit();
    await Promise.all([restarted, stopped]);
    expect(fixture.applications).toHaveLength(1);
    expect(fixture.runtimes[0].close).toHaveBeenCalledOnce();
    expect(fixture.onStopped).toHaveBeenCalledOnce();
    expect(fixture.lifecycle.getStatus().phase).toBe('stopped');
  });

  it('honors a stop received during full reinitialization before launching a replacement window', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    let finishInitialization!: () => void;
    fixture.createRuntime.mockImplementationOnce((callbacks: any) => {
      const runtime = {
        rendererUrl: 'http://127.0.0.1:5199/',
        initialize: vi.fn(() => new Promise<void>((resolve) => (finishInitialization = resolve))),
        close: vi.fn(async () => {}),
        launchApplication: vi.fn(() => {
          const application = new ApplicationProcess(40001);
          fixture.applications.push(application);
          return application;
        }),
        callbacks,
      };
      fixture.runtimes.push(runtime);
      return runtime;
    });
    const restarted = fixture.lifecycle.requestRestart({ full: true });
    await vi.waitFor(() => expect(fixture.applications[0].send).toHaveBeenCalledOnce());
    fixture.applications[0].answerClose(true);
    fixture.applications[0].finishExit();
    await vi.waitFor(() => expect(fixture.runtimes).toHaveLength(2));
    const stopped = fixture.lifecycle.requestStop();
    finishInitialization();
    await new Promise((resolve) => setImmediate(resolve));
    try {
      expect(fixture.applications).toHaveLength(1);
    } finally {
      const replacement = fixture.applications[1];
      if (replacement) {
        await vi.waitFor(() => expect(replacement.send).toHaveBeenCalledOnce());
        replacement.answerClose(true);
        replacement.finishExit();
      }
    }
    await Promise.all([restarted, stopped]);
    expect(fixture.lifecycle.getStatus().phase).toBe('stopped');
  });

  it('records the actual renderer-ready data paths and cleans up after an ordinary application exit', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    fixture.applications[0].emit('message', {
      type: 'mk-studio:development',
      action: 'ready',
      userDataPath: 'C:\\Users\\fixture\\AppData\\Roaming\\MK Video Studio',
      dbPath: 'C:\\Users\\fixture\\AppData\\Roaming\\MK Video Studio\\studio.sqlite',
    });
    expect(fixture.lifecycle.getStatus()).toMatchObject({
      phase: 'running',
      electronPid: 40000,
      dbPath: expect.stringContaining('studio.sqlite'),
    });
    fixture.applications[0].finishExit();
    await vi.waitFor(() => expect(fixture.runtimes[0].close).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(fixture.onStopped).toHaveBeenCalledOnce());
  });

  it('retains an application when its IPC close request cannot be delivered', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    fixture.applications[0].connected = false;
    await expect(fixture.lifecycle.requestRestart()).resolves.toMatchObject({ accepted: false });
    expect(fixture.applications[0].kill).not.toHaveBeenCalled();
    expect(fixture.runtimes[0].close).not.toHaveBeenCalled();
    expect(fixture.lifecycle.getStatus().lastError).toContain('连接');
  });

  it('reports a failed renderer without stopping its recoverable application', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    fixture.applications[0].emit('message', {
      type: 'mk-studio:development',
      action: 'failed',
      message: '工作台入口模块加载失败',
    });
    expect(fixture.lifecycle.getStatus()).toMatchObject({
      phase: 'error',
      electronPid: 40000,
      lastError: '工作台入口模块加载失败',
    });
    expect(fixture.applications[0].kill).not.toHaveBeenCalled();
    expect(fixture.runtimes[0].close).not.toHaveBeenCalled();
  });
});

describe('development close IPC', () => {
  it('ignores other request IDs and waits for process exit after an accepted response', async () => {
    const application = new ApplicationProcess(50000);
    const closed = requestApplicationClose(application);
    application.emit('message', {
      type: 'mk-studio:development',
      action: 'close-result',
      requestId: 'another-request',
      accepted: false,
    });
    application.answerClose(true);
    application.emit('disconnect');
    let finished = false;
    void closed.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    application.finishExit();
    await expect(closed).resolves.toBe(true);
  });
});

describe('development runner-only updates', () => {
  function lastMessage(application: ApplicationProcess) {
    return application.send.mock.calls.at(-1)?.[0] as { action: string; requestId: string };
  }

  function answerRunnerReload(application: ApplicationProcess, ok = true) {
    application.emit('message', {
      type: 'mk-studio:development',
      action: 'runner-reloaded',
      requestId: lastMessage(application).requestId,
      ok,
      ...(ok ? {} : { message: '任务进程启动超时。' }),
    });
  }

  it('replaces only the background runner when just its bundle changed', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner', { changed: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    expect(lastMessage(application).action).toBe('reload-runner');
    answerRunnerReload(application);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.applications).toHaveLength(1);
    expect(application.send).toHaveBeenCalledOnce();
    expect(fixture.lifecycle.getStatus().lastError).toBeNull();
  });

  it('ignores a rebuild whose bundle content did not change', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner', { changed: false });
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildComplete('main', { changed: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.applications[0].send).not.toHaveBeenCalled();
  });

  it('falls back to a confirmed restart when the main bundle also changed', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildStart('main');
    fixture.runtimes[0].callbacks.onBuildComplete('runner', { changed: true });
    fixture.runtimes[0].callbacks.onBuildComplete('main', { changed: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    expect(lastMessage(application).action).toBe('close');
    application.answerClose(false);
  });

  it('keeps the application and reports the reason when the replacement fails', async () => {
    const fixture = createFixture();
    await fixture.lifecycle.start();
    const application = fixture.applications[0];
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner', { changed: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledOnce());
    answerRunnerReload(application, false);
    await vi.waitFor(() =>
      expect(fixture.lifecycle.getStatus().lastError).toContain('任务进程启动超时'),
    );
    expect(fixture.applications).toHaveLength(1);
    // 修好代码后的下一次构建会再次替换。
    fixture.runtimes[0].callbacks.onBuildStart('runner');
    fixture.runtimes[0].callbacks.onBuildComplete('runner', { changed: true });
    await vi.waitFor(() => expect(application.send).toHaveBeenCalledTimes(2));
    expect(lastMessage(application).action).toBe('reload-runner');
    answerRunnerReload(application);
  });
});
