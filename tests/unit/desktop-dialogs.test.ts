import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { join, resolve } from 'node:path';
import type { BrowserWindow } from 'electron';
import { DesktopFiles } from '../../src/main/desktop-files';
import type { createRunnerHost } from '../../src/main/runner-host';

const handlers = vi.hoisted(() => new Map<string, (...arguments_: any[]) => any>());
const nativeDialogs = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
}));
vi.mock('electron', () => ({
  dialog: nativeDialogs,
  ipcMain: {
    handle: (channel: string, callback: (...arguments_: any[]) => any) =>
      handlers.set(channel, callback),
  },
}));
import { createDesktopDialogs } from '../../src/main/desktop-dialogs';

function setup(request = vi.fn().mockResolvedValue({ ok: true, value: { pending: false } })) {
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    getURL: () => 'file:///studio/index.html',
  });
  const nativeReload = contents.reload;
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    reload: vi.fn(),
    close() {
      const event = { preventDefault: vi.fn() };
      window.emit('close', event);
      if (!event.preventDefault.mock.calls.length) window.emit('closed');
    },
  });
  const controller = createDesktopDialogs(
    window as unknown as BrowserWindow,
    { request } as unknown as ReturnType<typeof createRunnerHost>,
    new DesktopFiles(),
  );
  function invoke(method: string, input?: unknown) {
    return handlers.get('studio:desktop')!(
      { sender: contents, senderFrame: contents.mainFrame },
      method,
      input,
    );
  }
  async function nextRequest() {
    await vi.waitFor(() => expect(contents.send).toHaveBeenCalled());
    const result = contents.send.mock.calls.at(-1)![1];
    contents.send.mockClear();
    return result;
  }
  return { window, contents, controller, nativeReload, invoke, nextRequest };
}

beforeEach(() => {
  handlers.clear();
  nativeDialogs.showOpenDialog.mockReset().mockResolvedValue({ canceled: true, filePaths: [] });
  nativeDialogs.showSaveDialog.mockReset().mockResolvedValue({ canceled: true });
});

describe('native file dialogs', () => {
  it('uses a parented native open dialog with file filters and multiple selection', async () => {
    const fixture = setup();
    const paths = [resolve('first.png'), resolve('second.jpg')];
    nativeDialogs.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: paths });
    const selecting = fixture.controller.chooseFiles({
      title: '上传素材',
      kind: 'open',
      multiple: true,
      extensions: ['png', 'jpg'],
      initialPath: resolve('tests/fixtures'),
    });
    expect(nativeDialogs.showOpenDialog).toHaveBeenCalledOnce();
    await expect(selecting).resolves.toEqual({ paths, overwrite: false });
    expect(nativeDialogs.showOpenDialog).toHaveBeenCalledWith(fixture.window, {
      title: '上传素材',
      defaultPath: resolve('tests/fixtures'),
      filters: [{ name: '支持的文件', extensions: ['png', 'jpg'] }],
      properties: ['openFile', 'multiSelections'],
    });
    expect(fixture.contents.send).not.toHaveBeenCalled();
  });

  it('uses the native folder picker without file filters or file multi-selection', async () => {
    const fixture = setup();
    const directory = resolve('tests');
    nativeDialogs.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [directory] });
    await expect(
      fixture.controller.chooseFiles({ title: '选择目录', kind: 'directory', multiple: true }),
    ).resolves.toEqual({ paths: [directory], overwrite: false });
    expect(nativeDialogs.showOpenDialog.mock.calls[0][1]).toMatchObject({
      properties: ['openDirectory'],
    });
    expect(nativeDialogs.showOpenDialog.mock.calls[0][1].filters).toBeUndefined();
  });

  it('uses native save and overwrite confirmation while preserving the suggested filename', async () => {
    const fixture = setup();
    const target = resolve('tests/unit/desktop-dialogs.test.ts');
    nativeDialogs.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
    await expect(
      fixture.controller.chooseFiles({
        title: '导出文件',
        kind: 'save',
        initialPath: resolve('tests'),
        defaultName: 'export.ts',
        extensions: ['ts'],
      }),
    ).resolves.toEqual({ paths: [target], overwrite: true });
    expect(nativeDialogs.showSaveDialog).toHaveBeenCalledWith(fixture.window, {
      title: '导出文件',
      defaultPath: join(resolve('tests'), 'export.ts'),
      filters: [{ name: '支持的文件', extensions: ['ts'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    expect(fixture.contents.send).not.toHaveBeenCalled();
  });

  it('returns cancellation without asking the renderer to select or overwrite a file', async () => {
    const fixture = setup();
    await expect(
      fixture.controller.chooseFiles({ title: '选择文件', kind: 'open' }),
    ).resolves.toBeNull();
    await expect(
      fixture.controller.chooseFiles({ title: '保存文件', kind: 'save' }),
    ).resolves.toBeNull();
    expect(fixture.contents.send).not.toHaveBeenCalled();
  });

  it('adds a missing extension and reopens native confirmation if that final target already exists', async () => {
    const fixture = setup();
    const target = resolve('tsconfig.json');
    nativeDialogs.showSaveDialog
      .mockResolvedValueOnce({ canceled: false, filePath: target.slice(0, -5) })
      .mockResolvedValueOnce({ canceled: false, filePath: target });
    await expect(
      fixture.controller.chooseFiles({ title: '保存文件', kind: 'save', extensions: ['json'] }),
    ).resolves.toEqual({ paths: [target], overwrite: true });
    expect(nativeDialogs.showSaveDialog).toHaveBeenCalledTimes(2);
    expect(nativeDialogs.showSaveDialog.mock.calls[1][1].defaultPath).toBe(target);
  });

  it('keeps cancellation at the final native overwrite confirmation', async () => {
    const fixture = setup();
    const target = resolve('tsconfig.json');
    nativeDialogs.showSaveDialog
      .mockResolvedValueOnce({ canceled: false, filePath: target.slice(0, -5) })
      .mockResolvedValueOnce({ canceled: true });
    await expect(
      fixture.controller.chooseFiles({ title: '保存文件', kind: 'save', extensions: ['json'] }),
    ).resolves.toBeNull();
  });

  it('does not expose obsolete file browser commands over desktop IPC', async () => {
    const fixture = setup();
    for (const method of ['browse', 'createDirectory', 'validateSelection']) {
      await expect(fixture.invoke(method, {})).resolves.toMatchObject({ ok: false });
    }
  });

  it('does not reopen a late native save result after the originating page has left', async () => {
    const fixture = setup();
    let finishNative!: (value: { canceled: boolean; filePath: string }) => void;
    nativeDialogs.showSaveDialog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNative = resolve;
        }),
    );
    const selecting = fixture.controller.chooseFiles({
      title: '保存文件',
      kind: 'save',
      extensions: ['json'],
    });
    fixture.contents.emit('did-start-navigation', {}, 'file:///studio/index.html', false, true);
    await expect(selecting).resolves.toBeNull();
    finishNative({ canceled: false, filePath: resolve('tsconfig') });
    await Promise.resolve();
    await Promise.resolve();
    expect(nativeDialogs.showSaveDialog).toHaveBeenCalledOnce();
  });
});

describe('desktop dialog lifecycle', () => {
  it('can close before the renderer can display a confirmation', () => {
    const fixture = setup();
    const closed = vi.fn();
    fixture.window.on('closed', closed);
    fixture.window.close();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('allows startup reloads without waiting for an unavailable confirmation host', () => {
    const fixture = setup();
    fixture.contents.reload();
    expect(fixture.nativeReload).toHaveBeenCalledOnce();
    const preventDefault = vi.fn();
    fixture.contents.emit('will-navigate', { preventDefault }, 'file:///studio/index.html');
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('keeps the window alive after cancellation and allows the next close attempt', async () => {
    const fixture = setup();
    const closed = vi.fn();
    fixture.window.on('closed', closed);
    await fixture.invoke('ready');
    fixture.window.close();
    const first = await fixture.nextRequest();
    expect(first).toMatchObject({ type: 'leave', action: 'close', cloudPending: false });
    await fixture.invoke('respond', { id: first.id, value: false });
    expect(closed).not.toHaveBeenCalled();
    fixture.window.close();
    const second = await fixture.nextRequest();
    await fixture.invoke('respond', { id: second.id, value: true });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it('protects programmatic reload and continues only after a positive answer', async () => {
    const fixture = setup();
    await fixture.invoke('ready');
    fixture.contents.reload();
    const first = await fixture.nextRequest();
    expect(first).toMatchObject({ type: 'leave', action: 'reload' });
    await fixture.invoke('respond', { id: first.id, value: false });
    expect(fixture.nativeReload).not.toHaveBeenCalled();
    fixture.contents.reload();
    const second = await fixture.nextRequest();
    await fixture.invoke('respond', { id: second.id, value: true });
    await vi.waitFor(() => expect(fixture.nativeReload).toHaveBeenCalledOnce());
  });

  it('returns the cancellation or acceptance of a managed normal close', async () => {
    const fixture = setup();
    await fixture.invoke('ready');
    const canceledClose = fixture.controller.requestClose();
    const canceledRequest = await fixture.nextRequest();
    await fixture.invoke('respond', { id: canceledRequest.id, value: false });
    await expect(canceledClose).resolves.toBe(false);
    const acceptedClose = fixture.controller.requestClose();
    const acceptedRequest = await fixture.nextRequest();
    await fixture.invoke('respond', { id: acceptedRequest.id, value: true });
    await expect(acceptedClose).resolves.toBe(true);
  });

  it('keeps a renderer-initiated full reload blocked until the app confirms', async () => {
    const fixture = setup();
    await fixture.invoke('ready');
    const preventDefault = vi.fn();
    fixture.contents.emit('will-prevent-unload', { preventDefault });
    const request = await fixture.nextRequest();
    expect(request).toMatchObject({ type: 'leave', action: 'reload' });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(fixture.nativeReload).not.toHaveBeenCalled();
    await fixture.invoke('respond', { id: request.id, value: false });
    expect(fixture.nativeReload).not.toHaveBeenCalled();
  });

  it('lets F5 recover immediately after guards are disabled while an old cloud check is pending', async () => {
    let completeCloud!: (value: unknown) => void;
    const fixture = setup(vi.fn(() => new Promise((resolve) => (completeCloud = resolve))));
    await fixture.invoke('ready');
    const oldClose = fixture.controller.requestClose();
    await Promise.resolve();
    fixture.controller.disableGuards();
    const preventDefault = vi.fn();
    fixture.contents.emit(
      'before-input-event',
      { preventDefault },
      {
        type: 'keyDown',
        key: 'F5',
        control: false,
        shift: false,
        isAutoRepeat: false,
      },
    );
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(fixture.nativeReload).toHaveBeenCalledOnce();
    completeCloud({ ok: true, value: { pending: false } });
    await expect(oldClose).resolves.toBe(false);
    expect(fixture.contents.send).not.toHaveBeenCalled();
  });

  it('keeps a new confirmation active after navigation invalidates an older close check', async () => {
    let completeCloud!: (value: unknown) => void;
    const fixture = setup(vi.fn(() => new Promise((resolve) => (completeCloud = resolve))));
    await fixture.invoke('ready');
    const oldClose = fixture.controller.requestClose();
    await Promise.resolve();
    fixture.contents.emit('did-start-navigation', {}, 'file:///studio/index.html', false, true);
    await fixture.invoke('ready');
    fixture.contents.reload();
    const newRequest = await fixture.nextRequest();
    expect(newRequest).toMatchObject({ type: 'leave', action: 'reload' });
    completeCloud({ ok: true, value: { pending: false } });
    await expect(oldClose).resolves.toBe(false);
    fixture.contents.reload();
    expect(fixture.contents.send).not.toHaveBeenCalled();
    await fixture.invoke('respond', { id: newRequest.id, value: false });
    expect(fixture.nativeReload).not.toHaveBeenCalled();
  });

  it('never creates a late confirmation after the window has closed', async () => {
    let completeCloud!: (value: unknown) => void;
    const fixture = setup(vi.fn(() => new Promise((resolve) => (completeCloud = resolve))));
    await fixture.invoke('ready');
    const oldClose = fixture.controller.requestClose();
    await Promise.resolve();
    fixture.window.emit('closed');
    completeCloud({ ok: true, value: { pending: false } });
    await expect(oldClose).resolves.toBe(false);
    expect(fixture.contents.send).not.toHaveBeenCalled();
  });

  it('restores unsaved protection when a recovered workspace reports readiness', async () => {
    const fixture = setup();
    fixture.controller.disableGuards();
    fixture.contents.reload();
    expect(fixture.nativeReload).toHaveBeenCalledOnce();
    await fixture.invoke('ready');
    fixture.contents.reload();
    const request = await fixture.nextRequest();
    expect(request).toMatchObject({ type: 'leave', action: 'reload' });
    expect(fixture.nativeReload).toHaveBeenCalledOnce();
    await fixture.invoke('respond', { id: request.id, value: false });
    expect(fixture.nativeReload).toHaveBeenCalledOnce();
  });

  it('offers an explicit exit choice if the cloud status query fails', async () => {
    const fixture = setup(vi.fn().mockRejectedValue(new Error('runner stopped')));
    await fixture.invoke('ready');
    fixture.window.close();
    const request = await fixture.nextRequest();
    expect(request).toMatchObject({ type: 'leave', cloudUnknown: true });
    await fixture.invoke('respond', { id: request.id, value: false });
  });

  it('still offers an exit choice when the runner throws before returning a promise', async () => {
    const fixture = setup(
      vi.fn(() => {
        throw new Error('runner unavailable');
      }),
    );
    await fixture.invoke('ready');
    fixture.window.close();
    const request = await fixture.nextRequest();
    expect(request).toMatchObject({ type: 'leave', cloudUnknown: true });
    await fixture.invoke('respond', { id: request.id, value: false });
  });

  it('cancels pending file selection if the window is destroyed', async () => {
    const fixture = setup();
    nativeDialogs.showOpenDialog.mockImplementationOnce(() => new Promise(() => {}));
    const selected = fixture.controller.chooseFiles({ kind: 'open', title: '选择文件' });
    fixture.window.emit('closed');
    await expect(selected).resolves.toBeNull();
  });

  it('checks active tasks for update leave confirmation without prematurely closing the window', async () => {
    const request = vi.fn((method: string) => {
      if (method === '_system.activeTasks') {
        return Promise.resolve({ ok: true, value: { activeJobs: 2, activeMediaTools: 1 } });
      }
      return Promise.resolve({ ok: true, value: { pending: false } });
    });
    const fixture = setup(request);
    const closed = vi.fn();
    fixture.window.on('closed', closed);
    await fixture.invoke('ready');

    const updateConfirm = fixture.controller.confirmLeaveForUpdate();
    const dialogRequest = await fixture.nextRequest();
    expect(dialogRequest).toMatchObject({
      type: 'leave',
      action: 'close',
      reason: 'update',
      cloudPending: false,
      activeJobsCount: 2,
      activeMediaToolsCount: 1,
    });
    await fixture.invoke('respond', { id: dialogRequest.id, value: true });
    await expect(updateConfirm).resolves.toBe(true);
    expect(closed).not.toHaveBeenCalled();
  });
});
