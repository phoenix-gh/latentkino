// 先建立 Tailwind 层顺序，避免功能页面先声明 components 后被 base 重置覆盖。
import { uiText } from './i18n/text';
import './styles.css';
import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ThemeProvider } from './theme';
import { DialogHost } from './dialogs';
import { DesktopDialogs, DesktopFailure } from './DesktopDialogs';
import { Button } from '../components/ui/button';

type WorkspaceStartup = {
  signal: AbortSignal;
  onReady: () => void;
};

class AppErrorBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error('工作台渲染失败', error);
  }

  render() {
    return this.state.failed ? (
      <main className="empty">
        <h1>{uiText('工作台加载异常')}</h1>
        <p>{uiText('项目和设置仍保留。请重新加载界面。')}</p>
        <Button onClick={() => window.studio.desktop.reload()}>{uiText('重新加载')}</Button>
      </main>
    ) : (
      this.props.children
    );
  }
}

function CommittedWorkspace({
  onReady,
  children,
}: React.PropsWithChildren<{ onReady: () => void }>) {
  useLayoutEffect(onReady, [onReady]);
  return children;
}

export async function renderWorkspace({ signal, onReady }: WorkspaceStartup) {
  const failure = window.studio ? await window.studio.desktop.failure() : null;
  if (signal.aborted) return;
  const root = createRoot(document.getElementById('root')!);
  const cancelRender = () => root.unmount();
  signal.addEventListener('abort', cancelRender, { once: true });

  function markCommitted() {
    signal.removeEventListener('abort', cancelRender);
    onReady();
  }

  root.render(
    <CommittedWorkspace onReady={markCommitted}>
      <ThemeProvider>
        {!window.studio ? (
          <main className="empty">
            <h1>MK Video Studio</h1>
            <p>{uiText('请通过桌面应用打开工作台。')}</p>
          </main>
        ) : failure ? (
          <DesktopFailure {...failure} />
        ) : (
          <>
            <AppErrorBoundary>
              <App />
            </AppErrorBoundary>
            <DialogHost />
            <DesktopDialogs />
          </>
        )}
      </ThemeProvider>
    </CommittedWorkspace>,
  );
}
