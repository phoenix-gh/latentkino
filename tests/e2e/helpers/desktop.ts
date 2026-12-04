import { _electron as electron, type ElectronApplication } from '@playwright/test';
import { resolve } from 'node:path';
export async function closeDesktop(application: ElectronApplication) {
  // 仅清理使用临时数据的隔离应用；实际退出保护仍通过 close/quit 的交互测试验证。
  await application
    .evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
    })
    .catch(() => {});
  await application.close();
}
export async function launchDesktop(
  data: string,
  systemLocales?: string,
  extraEnv?: Record<string, string>,
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [process.env.MK_STUDIO_TEST_APP ?? resolve('.cache/e2e-app')],
    env: {
      ...env,
      MK_STUDIO_DATA: data,
      MK_STUDIO_TEST: '1',
      ...(systemLocales ? { MK_STUDIO_TEST_LOCALES: systemLocales } : {}),
      MK_STUDIO_TOOLS_DIR: resolve('resources/media-tools'),
      ...extraEnv,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  await page.waitForSelector('.application');
  const closeApplication = app.close.bind(app);
  // 测试数据是隔离的，清理直接销毁测试窗口，避免未保存保护挂起整个测试进程。
  app.close = async () => {
    await app
      .evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.destroy();
      })
      .catch(() => {});
    await closeApplication();
  };
  return app;
}
