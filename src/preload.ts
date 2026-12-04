import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { API_METHODS, type StudioApi } from './shared/api';
const api: Record<string, unknown> = {};
for (const [group, methods] of Object.entries(API_METHODS)) {
  const bound: Record<string, unknown> = {};
  for (const method of methods)
    bound[method] = (input: unknown) =>
      ipcRenderer.invoke('studio:request', `${group}.${method}`, input);
  api[group] = bound;
}
api.subscribe = (listener: (event: unknown) => void) => {
  const receive = (_: unknown, event: unknown) => listener(event);
  ipcRenderer.on('studio:event', receive);
  return () => ipcRenderer.removeListener('studio:event', receive);
};
// 外部 agent 连接信息由主进程保存，不经过后台任务进程。
api.agentConnection = {
  get: () => ipcRenderer.invoke('studio:agent-connection', 'get'),
  resetToken: () => ipcRenderer.invoke('studio:agent-connection', 'resetToken'),
};
api.updater = {
  getState: () => ipcRenderer.invoke('studio:updater', 'getState'),
  setAutoCheck: (enabled: boolean) =>
    ipcRenderer.invoke('studio:updater', 'setAutoCheck', { enabled }),
  check: () => ipcRenderer.invoke('studio:updater', 'check'),
  download: () => ipcRenderer.invoke('studio:updater', 'download'),
  cancelDownload: () => ipcRenderer.invoke('studio:updater', 'cancelDownload'),
  skipVersion: (version: string) =>
    ipcRenderer.invoke('studio:updater', 'skipVersion', { version }),
  setInstallOnQuit: (enabled: boolean) =>
    ipcRenderer.invoke('studio:updater', 'setInstallOnQuit', { enabled }),
  installNow: () => ipcRenderer.invoke('studio:updater', 'installNow'),
  revealDownloaded: () => ipcRenderer.invoke('studio:updater', 'revealDownloaded'),
  subscribe: (listener: (snapshot: unknown) => void) => {
    const receive = (_: unknown, snapshot: unknown) => listener(snapshot);
    ipcRenderer.on('studio:updater-event', receive);
    return () => ipcRenderer.removeListener('studio:updater-event', receive);
  },
};
api.renderGraphicMotion = (input: unknown) =>
  ipcRenderer.invoke('studio:render-graphic-motion', input);
api.desktop = {
  systemLanguages:
    process.argv
      .find((argument) => argument.startsWith('--mk-system-languages='))
      ?.split('=')[1]
      .split(',') ?? navigator.languages,
  setInterfaceLanguage: (language: string) =>
    ipcRenderer.send('studio:interface-language', language),
  filePath: (file: File) => webUtils.getPathForFile(file),
  subscribe: (listener: (request: unknown) => void) => {
    const receive = (_: unknown, request: unknown) => listener(request);
    ipcRenderer.on('studio:desktop-event', receive);
    return () => ipcRenderer.removeListener('studio:desktop-event', receive);
  },
  ready: () => ipcRenderer.invoke('studio:desktop', 'ready'),
  loadingFailed: (message: string) => ipcRenderer.invoke('studio:loading-failed', message),
  respond: (id: string, value: unknown) =>
    ipcRenderer.invoke('studio:desktop', 'respond', { id, value }),
  chooseFiles: (input: unknown) => ipcRenderer.invoke('studio:desktop', 'chooseFiles', input),
  readJson: (input: unknown) => ipcRenderer.invoke('studio:desktop', 'readJson', input),
  writeJson: (input: unknown) => ipcRenderer.invoke('studio:desktop', 'writeJson', input),
  copyImageAt: (input: unknown) => ipcRenderer.invoke('studio:desktop', 'copyImageAt', input),
  reload: () => ipcRenderer.invoke('studio:desktop', 'reload'),
  recover: () => ipcRenderer.invoke('studio:recover'),
  failure: () => ipcRenderer.invoke('studio:failure'),
};
contextBridge.exposeInMainWorld('studio', api as StudioApi);
