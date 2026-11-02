import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createDevelopmentControl } from '../../src/main/development-control';

function setup(enabled = true, requestClose = vi.fn().mockResolvedValue(true)) {
  const transport = Object.assign(new EventEmitter(), {
    connected: true,
    send: vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
      callback?.(null);
    }),
  });
  const control = createDevelopmentControl({ enabled, transport, requestClose });
  return { transport, control, requestClose };
}

describe('managed development control', () => {
  it('leaves ordinary and packaged app processes untouched', async () => {
    const fixture = setup(false);
    fixture.transport.emit('message', {
      type: 'mk-studio:development',
      action: 'close',
      requestId: 'ordinary',
    });
    expect(fixture.requestClose).not.toHaveBeenCalled();
    expect(await fixture.control.requestRestart()).toBe(false);
    expect(fixture.transport.send).not.toHaveBeenCalled();
  });

  it('reports a canceled close without terminating the application', async () => {
    const fixture = setup(true, vi.fn().mockResolvedValue(false));
    fixture.transport.emit('message', {
      type: 'mk-studio:development',
      action: 'close',
      requestId: 'cancel',
    });
    await vi.waitFor(() =>
      expect(fixture.transport.send).toHaveBeenCalledWith({
        type: 'mk-studio:development',
        action: 'close-result',
        requestId: 'cancel',
        accepted: false,
      }),
    );
  });

  it('acknowledges an accepted request only after the normal close check completes', async () => {
    let completeClose!: (accepted: boolean) => void;
    const requestClose = vi.fn(() => new Promise<boolean>((resolve) => (completeClose = resolve)));
    const fixture = setup(true, requestClose);
    fixture.transport.emit('message', {
      type: 'mk-studio:development',
      action: 'close',
      requestId: 'accepted',
    });
    expect(fixture.transport.send).not.toHaveBeenCalled();
    completeClose(true);
    await vi.waitFor(() =>
      expect(fixture.transport.send).toHaveBeenCalledWith({
        type: 'mk-studio:development',
        action: 'close-result',
        requestId: 'accepted',
        accepted: true,
      }),
    );
  });

  it('ignores malformed or repeated close requests', async () => {
    const fixture = setup();
    fixture.transport.emit('message', { type: 'other', action: 'close', requestId: 'first' });
    fixture.transport.emit('message', { type: 'mk-studio:development', action: 'close' });
    const request = { type: 'mk-studio:development', action: 'close', requestId: 'first' };
    fixture.transport.emit('message', request);
    fixture.transport.emit('message', request);
    await vi.waitFor(() => expect(fixture.requestClose).toHaveBeenCalledOnce());
    expect(fixture.transport.send).toHaveBeenCalledOnce();
  });

  it('turns close-check failures into a refusal and tolerates an IPC disconnect', async () => {
    const fixture = setup(true, vi.fn().mockRejectedValue(new Error('unavailable')));
    fixture.transport.send.mockImplementation(() => {
      throw new Error('disconnected');
    });
    fixture.transport.emit('message', {
      type: 'mk-studio:development',
      action: 'close',
      requestId: 'failed',
    });
    await vi.waitFor(() => expect(fixture.transport.send).toHaveBeenCalledOnce());
    expect(await fixture.control.requestRestart()).toBe(false);
  });

  it('does not claim recovery was delegated after an IPC disconnect', async () => {
    const fixture = setup();
    fixture.transport.connected = false;
    expect(await fixture.control.requestRestart()).toBe(false);
    expect(fixture.transport.send).not.toHaveBeenCalled();
  });

  it('reports asynchronous send failures instead of leaving recovery permanently pending', async () => {
    const fixture = setup();
    fixture.transport.send.mockImplementation((_message, callback) => {
      queueMicrotask(() => callback?.(new Error('IPC channel closed')));
    });
    expect(await fixture.control.requestRestart()).toBe(false);
  });

  it('reports renderer readiness and delegates recovery to the parent', async () => {
    const fixture = setup();
    fixture.control.reportReady({ userDataPath: 'user-data', dbPath: 'user-data/studio.sqlite' });
    expect(fixture.transport.send).toHaveBeenCalledWith({
      type: 'mk-studio:development',
      action: 'ready',
      userDataPath: 'user-data',
      dbPath: 'user-data/studio.sqlite',
    });
    expect(await fixture.control.requestRestart()).toBe(true);
    expect(fixture.transport.send).toHaveBeenLastCalledWith(
      { type: 'mk-studio:development', action: 'restart' },
      expect.any(Function),
    );
    fixture.control.dispose();
    expect(fixture.transport.listenerCount('message')).toBe(0);
  });
});

describe('managed runner reload', () => {
  it('replaces the background runner without requesting a window close', async () => {
    const transport = Object.assign(new EventEmitter(), {
      connected: true,
      send: vi.fn(),
    });
    const requestClose = vi.fn();
    const reloadRunner = vi.fn().mockResolvedValue(undefined);
    createDevelopmentControl({ enabled: true, transport, requestClose, reloadRunner });
    transport.emit('message', {
      type: 'mk-studio:development',
      action: 'reload-runner',
      requestId: 'runner-1',
    });
    await vi.waitFor(() =>
      expect(transport.send).toHaveBeenCalledWith({
        type: 'mk-studio:development',
        action: 'runner-reloaded',
        requestId: 'runner-1',
        ok: true,
      }),
    );
    expect(requestClose).not.toHaveBeenCalled();
  });

  it('reports a failed runner reload with its reason', async () => {
    const transport = Object.assign(new EventEmitter(), {
      connected: true,
      send: vi.fn(),
    });
    const reloadRunner = vi.fn().mockRejectedValue(new Error('任务进程启动超时。'));
    createDevelopmentControl({ enabled: true, transport, requestClose: vi.fn(), reloadRunner });
    transport.emit('message', {
      type: 'mk-studio:development',
      action: 'reload-runner',
      requestId: 'runner-2',
    });
    await vi.waitFor(() =>
      expect(transport.send).toHaveBeenCalledWith({
        type: 'mk-studio:development',
        action: 'runner-reloaded',
        requestId: 'runner-2',
        ok: false,
        message: '任务进程启动超时。',
      }),
    );
  });
});
