import { uiText } from './i18n/text';
export type WorkspaceLoadingFailure = {
  title: string;
  message: string;
};

type WorkspaceLoadingOptions = {
  onFailure: (failure: WorkspaceLoadingFailure) => void;
  timeoutMs?: number;
};

/** 在 React 和业务依赖执行前守护加载；失败后禁止迟到的异步渲染覆盖恢复入口。 */
export function createWorkspaceLoading({ onFailure, timeoutMs = 20000 }: WorkspaceLoadingOptions) {
  const controller = new AbortController();
  let state: 'loading' | 'ready' | 'failed' | 'disposed' = 'loading';
  const timer = setTimeout(
    () =>
      fail({
        title: '工作台加载超时',
        message: '工作台未能完成加载，请重试。项目和设置仍保留。',
      }),
    timeoutMs,
  );

  function fail(failure: unknown) {
    if (state !== 'loading') return;
    state = 'failed';
    clearTimeout(timer);
    controller.abort();
    const details =
      typeof failure === 'object' && failure !== null && 'title' in failure && 'message' in failure
        ? { title: String(failure.title), message: String(failure.message) }
        : {
            title: '工作台加载失败',
            message: failure instanceof Error ? failure.message : String(failure),
          };
    onFailure(details);
  }

  return {
    signal: controller.signal,
    fail,
    complete() {
      if (state !== 'loading') return;
      state = 'ready';
      clearTimeout(timer);
    },
    dispose() {
      state = 'disposed';
      clearTimeout(timer);
      controller.abort();
    },
  };
}

function showLoadingFailure({ title, message }: WorkspaceLoadingFailure) {
  const root = document.getElementById('root');
  if (!root) return;
  const surface = document.createElement('main');
  surface.setAttribute('role', 'alert');
  surface.dataset.workspaceFailure = '';
  surface.style.cssText =
    'box-sizing:border-box;min-height:100vh;padding:48px;background:#0d151d;color:#dce8f2;font:15px/1.7 system-ui,sans-serif';
  const heading = document.createElement('h1');
  heading.textContent = uiText(title);
  const description = document.createElement('p');
  description.textContent = uiText('界面资源未能完成加载。项目和设置仍保留，可重新加载工作台。');
  const details = document.createElement('pre');
  details.textContent = uiText(message);
  details.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-width:840px';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = uiText('重新加载工作台');
  retry.style.cssText =
    'border:1px solid #476071;border-radius:7px;padding:9px 18px;background:#1b3446;color:inherit;font:inherit;cursor:pointer';
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    try {
      if (window.studio?.desktop) await window.studio.desktop.recover();
      else window.location.reload();
    } catch (error) {
      details.textContent = error instanceof Error ? error.message : String(error);
      retry.disabled = false;
    }
  });
  surface.append(heading, description, details, retry);
  root.replaceChildren(surface);
}

/** 这里只依赖浏览器 API，工作台的 React、样式或组件依赖失效时仍能提供恢复按钮。 */
export function watchWorkspaceLoading() {
  const loading = createWorkspaceLoading({
    onFailure(failure) {
      removeListeners();
      showLoadingFailure(failure);
      void window.studio?.desktop.loadingFailed?.(failure.message).catch(() => {});
    },
  });

  function handleError(event: Event) {
    if (event instanceof ErrorEvent) {
      loading.fail(event.error ?? new Error(event.message || '界面脚本未能执行。'));
    } else if (event.target instanceof HTMLScriptElement) {
      loading.fail(new Error('界面脚本未能下载，请重新加载工作台。'));
    }
  }

  function handleRejection(event: PromiseRejectionEvent) {
    loading.fail(event.reason);
  }

  function removeListeners() {
    window.removeEventListener('error', handleError, true);
    window.removeEventListener('unhandledrejection', handleRejection);
  }

  window.addEventListener('error', handleError, true);
  window.addEventListener('unhandledrejection', handleRejection);

  return {
    signal: loading.signal,
    fail: loading.fail,
    complete() {
      loading.complete();
      removeListeners();
    },
    dispose() {
      removeListeners();
      loading.dispose();
    },
  };
}
