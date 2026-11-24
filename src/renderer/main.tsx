import { uiText } from './i18n/text';
import { watchWorkspaceLoading } from './workspace-loading';

const startupTitle = document.querySelector('[data-startup-title]');
const startupDescription = document.querySelector('[data-startup-description]');
if (startupTitle) startupTitle.textContent = uiText('正在加载工作台…');
if (startupDescription) startupDescription.textContent = uiText('正在准备界面资源，请稍候。');
const loading = watchWorkspaceLoading();

// 业务依赖必须异步导入，否则依赖请求失败时连错误边界和恢复入口都无法执行。
void import('./workspace')
  .then(({ renderWorkspace }) =>
    renderWorkspace({ signal: loading.signal, onReady: loading.complete }),
  )
  .catch(loading.fail);

if (import.meta.hot) import.meta.hot.dispose(loading.dispose);
