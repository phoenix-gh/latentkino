import { watchWorkspaceLoading } from './workspace-loading';

const loading = watchWorkspaceLoading();

// 业务依赖必须异步导入，否则依赖请求失败时连错误边界和恢复入口都无法执行。
void import('./workspace')
  .then(({ renderWorkspace }) =>
    renderWorkspace({ signal: loading.signal, onReady: loading.complete }),
  )
  .catch(loading.fail);

if (import.meta.hot) import.meta.hot.dispose(loading.dispose);
