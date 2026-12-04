import { ipcMain, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import type {
  DesktopDialogRequest,
  FileDialogOptions,
  FileSelection,
} from '../shared/desktop-dialogs';
import { DesktopFiles } from './desktop-files';
import type { RunnerProcess } from './replaceable-runner';
import { chooseNativeFiles } from './native-file-dialogs';

/** 关闭与刷新保留应用内草稿确认；文件操作直接调用所属窗口的系统对话框。 */
export function createDesktopDialogs(
  window: BrowserWindow,
  host: Pick<RunnerProcess, 'request'>,
  files: DesktopFiles,
  options: {
    translate?: (source: string) => string;
    onReady?: () => void;
    onLoadStarted?: (url: string) => void;
  } = {},
) {
  const translate = options.translate ?? ((source: string) => source);
  const pending = new Map<
    string,
    {
      request: DesktopDialogRequest;
      resolve: (value: boolean | null) => void;
    }
  >();
  const cancelFileDialogs = new Set<() => void>();
  let rendererReady = false;
  let closeAllowed = false;
  let activeLeaveCheck: symbol | undefined;
  let guardsDisabled = false;
  const reload = window.webContents.reload.bind(window.webContents);
  const reloadIgnoringCache = window.webContents.reloadIgnoringCache.bind(window.webContents);

  function requestDialog(request: DesktopDialogRequest) {
    return new Promise<boolean | null>((resolve) => {
      pending.set(request.id, { request, resolve });
      if (rendererReady) {
        try {
          window.webContents.send('studio:desktop-event', request);
        } catch {
          pending.delete(request.id);
          resolve(null);
        }
      }
    });
  }

  function cancelDialogs() {
    for (const dialog of pending.values()) dialog.resolve(null);
    pending.clear();
    for (const cancel of cancelFileDialogs) cancel();
    cancelFileDialogs.clear();
  }

  function cancelLeaveCheck() {
    activeLeaveCheck = undefined;
    cancelDialogs();
  }

  function isCurrentLeaveCheck(check: symbol) {
    return activeLeaveCheck === check && !guardsDisabled && rendererReady && !window.isDestroyed();
  }

  async function chooseFiles(options: FileDialogOptions): Promise<FileSelection | null> {
    const controller = new AbortController();
    let cancel!: () => void;
    const canceled = new Promise<null>((resolve) => {
      cancel = () => {
        controller.abort();
        resolve(null);
      };
    });
    cancelFileDialogs.add(cancel);
    try {
      return await Promise.race([
        chooseNativeFiles(window, options, controller.signal, translate),
        canceled,
      ]);
    } finally {
      cancelFileDialogs.delete(cancel);
    }
  }

  async function requestLeave(
    action: 'close' | 'reload',
    ignoreCache = false,
    leaveOptions: { reason?: 'default' | 'update'; closeWindow?: boolean } = {},
  ): Promise<boolean> {
    const reason = leaveOptions.reason ?? 'default';
    const shouldCloseWindow = leaveOptions.closeWindow ?? true;
    if (window.isDestroyed()) return action === 'close';
    // 界面尚未挂载时没有可操作草稿，也无法回答确认；允许启动页刷新与正常退出。
    if (guardsDisabled || !rendererReady) {
      cancelLeaveCheck();
      if (action === 'close') {
        if (shouldCloseWindow) window.close();
      } else {
        (ignoreCache ? reloadIgnoringCache : reload)();
      }
      return true;
    }
    if (activeLeaveCheck) return false;
    const leaveCheck = Symbol(action);
    activeLeaveCheck = leaveCheck;
    try {
      let noticeTimer: ReturnType<typeof setTimeout> | undefined;
      let notice: any = null;
      let activeJobsCount = 0;
      let activeMediaToolsCount = 0;
      if (action === 'close') {
        try {
          // 后台无响应时仍让用户选择是否退出，避免关闭按钮一直等待后台超时。
          notice = await Promise.race([
            Promise.resolve()
              .then(() => host.request('cloud.exitNotice'))
              .catch(() => null),
            new Promise<null>((resolve) => {
              noticeTimer = setTimeout(() => resolve(null), 5000);
            }),
          ]);
        } finally {
          clearTimeout(noticeTimer);
        }
        if (reason === 'update' && isCurrentLeaveCheck(leaveCheck)) {
          let taskTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const taskSummary: any = await Promise.race([
              Promise.resolve()
                .then(() => host.request('_system.activeTasks'))
                .catch(() => null),
              new Promise<null>((resolve) => {
                taskTimer = setTimeout(() => resolve(null), 3000);
              }),
            ]);
            if (taskSummary?.ok && taskSummary.value) {
              activeJobsCount = Number(taskSummary.value.activeJobs ?? 0);
              activeMediaToolsCount = Number(taskSummary.value.activeMediaTools ?? 0);
            }
          } finally {
            clearTimeout(taskTimer);
          }
        }
      }
      // 查询不能撤回，但页面失效后的迟到结果不能再创建无人响应的确认。
      if (!isCurrentLeaveCheck(leaveCheck)) return false;
      const allowed = await requestDialog({
        id: randomUUID(),
        type: 'leave',
        action,
        ...(reason === 'update' ? { reason, activeJobsCount, activeMediaToolsCount } : {}),
        cloudPending: Boolean(notice?.ok && notice.value.pending),
        cloudUnknown: action === 'close' && !notice?.ok,
      });
      if (allowed !== true || !isCurrentLeaveCheck(leaveCheck)) return false;
      cancelDialogs();
      if (action === 'close') {
        if (shouldCloseWindow) {
          closeAllowed = true;
          window.close();
          closeAllowed = false;
        }
      } else {
        rendererReady = false;
        (ignoreCache ? reloadIgnoringCache : reload)();
      }
      return true;
    } finally {
      // 旧页面的异步收尾不能释放新页面正在等待用户回答的检查。
      if (activeLeaveCheck === leaveCheck) activeLeaveCheck = undefined;
    }
  }

  window.on('close', (event) => {
    if (closeAllowed || guardsDisabled || !rendererReady) return;
    event.preventDefault();
    void requestLeave('close').catch(console.error);
  });
  window.on('closed', cancelLeaveCheck);
  window.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (isInPlace || !isMainFrame) return;
    rendererReady = false;
    cancelLeaveCheck();
    options.onLoadStarted?.(url);
  });
  // Electron 的刷新入口与快捷键共用同一异步确认，取消时不销毁当前编辑状态。
  window.webContents.reload = () => {
    void requestLeave('reload').catch(console.error);
  };
  window.webContents.reloadIgnoringCache = () => {
    void requestLeave('reload', true).catch(console.error);
  };
  window.reload = () => {
    void requestLeave('reload').catch(console.error);
  };
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      event.preventDefault();
      void requestLeave('reload', input.shift).catch(console.error);
    }
  });
  window.webContents.on('will-prevent-unload', () => {
    // Vite 的整页重载来自页面本身。保持第一次卸载被阻止，再使用应用内异步确认。
    void requestLeave('reload').catch(console.error);
  });
  window.webContents.on('will-navigate', (event, url) => {
    // Vite 首次加载或更新依赖时可能先刷新页面，不能等待尚未就绪的确认宿主。
    if (!rendererReady && url === window.webContents.getURL()) return;
    event.preventDefault();
    if (url === window.webContents.getURL()) void requestLeave('reload').catch(console.error);
  });

  ipcMain.handle('studio:desktop', async (event, method: string, input: any) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('不支持的桌面操作。');
    }
    if (method === 'ready') {
      guardsDisabled = false;
      rendererReady = true;
      options.onReady?.();
      for (const dialog of pending.values()) {
        window.webContents.send('studio:desktop-event', dialog.request);
      }
      return;
    }
    if (method === 'respond') {
      const dialog = pending.get(input?.id);
      if (dialog) {
        pending.delete(input.id);
        dialog.resolve(input.value);
      }
      return;
    }
    if (method === 'reload') {
      void requestLeave('reload').catch(console.error);
      return;
    }
    try {
      let value: unknown;
      switch (method) {
        case 'chooseFiles':
          value = await chooseFiles(input);
          break;
        case 'readJson':
          value = await files.readJson(input);
          break;
        case 'writeJson':
          await files.writeJson(input);
          value = true;
          break;
        case 'copyImageAt':
          // 界面接管了右键菜单的控件（分镜参考素材卡片）用它保留“复制图片”。
          if (!Number.isFinite(input?.x) || !Number.isFinite(input?.y))
            throw new Error('复制位置无效。');
          window.webContents.copyImageAt(Math.round(input.x), Math.round(input.y));
          value = true;
          break;
        default:
          throw new Error('不支持的桌面操作。');
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'FILE_DIALOG_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  });
  return {
    chooseFiles,
    requestClose: () => requestLeave('close'),
    confirmLeaveForUpdate: () =>
      requestLeave('close', false, { reason: 'update', closeWindow: false }),
    enableGuards() {
      guardsDisabled = false;
    },
    disableGuards() {
      guardsDisabled = true;
      rendererReady = false;
      cancelLeaveCheck();
    },
  };
}
