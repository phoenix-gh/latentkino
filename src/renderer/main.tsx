import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { ThemeProvider } from './theme';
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
        <h1>工作台加载异常</h1>
        <p>项目和设置仍保留。请重新加载界面。</p>
        <button onClick={() => window.location.reload()}>重新加载</button>
      </main>
    ) : (
      this.props.children
    );
  }
}
createRoot(document.getElementById('root')!).render(
  window.studio ? (
    <ThemeProvider>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </ThemeProvider>
  ) : (
    <main className="empty">
      <h1>MK Video Studio</h1>
      <p>请通过桌面应用打开工作台。</p>
    </main>
  ),
);
