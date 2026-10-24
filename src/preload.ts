import { contextBridge, ipcRenderer } from 'electron';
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
contextBridge.exposeInMainWorld('studio', api as StudioApi);
