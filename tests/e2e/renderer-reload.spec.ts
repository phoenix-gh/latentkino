import { expect, test } from '@playwright/test';
import type { EventEmitter } from 'node:events';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

type ReloadProbe = {
  events: { name: string; prevented?: boolean }[];
  nativeCalls: string[];
};

test('renderer initiated reload uses an in-app discard choice and cancel preserves its draft', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await application.evaluate(({ BrowserWindow, dialog }) => {
        const events: ReloadProbe['events'] = [];
        const nativeCalls: string[] = [];
        Reflect.set(globalThis, 'workspaceReloadProbe', { events, nativeCalls });
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        contents.on('will-prevent-unload', (event) => {
          events.push({ name: 'will-prevent-unload', prevented: event.defaultPrevented });
        });
        contents.on('will-navigate', () => events.push({ name: 'will-navigate' }));
        contents.on('did-start-navigation', () => events.push({ name: 'did-start-navigation' }));
        contents.on('did-navigate', () => events.push({ name: 'did-navigate' }));
        // beforeunload 在 Electron 中静默阻止卸载；真正的 JavaScript 弹框走另一个显示入口。
        (contents as EventEmitter).on('-run-dialog', () =>
          nativeCalls.push('webContents:-run-dialog'),
        );
        dialog.showMessageBox = async () => {
          nativeCalls.push('showMessageBox');
          return { response: 1, checkboxChecked: false };
        };
        dialog.showMessageBoxSync = () => {
          nativeCalls.push('showMessageBoxSync');
          return 1;
        };
        dialog.showErrorBox = () => {
          nativeCalls.push('showErrorBox');
        };
      });
      const dialogNotifications: string[] = [];
      page.on('dialog', async (dialog) => {
        dialogNotifications.push(dialog.type());
        await dialog.dismiss().catch(() => {});
      });
      const draft = page.getByLabel('文字创意', { exact: true });
      const originalText = await draft.inputValue();
      const unsavedText = `${originalText}\n用于验证开发刷新保护的未保存创意`;
      await draft.fill(unsavedText);
      await expect(page.locator('.header-right')).toContainText('有未保存修改');

      await page.evaluate(() => window.location.reload());
      const confirmation = page.getByRole('alertdialog');
      await expect(confirmation).toContainText('当前内容尚未保存');
      await confirmation.getByRole('button', { name: '继续编辑', exact: true }).click();
      await expect(confirmation).toHaveCount(0);
      await expect(draft).toHaveValue(unsavedText);
      const canceledProbe = await application.evaluate(
        () => Reflect.get(globalThis, 'workspaceReloadProbe') as ReloadProbe,
      );
      expect(canceledProbe.events).toEqual([{ name: 'will-prevent-unload', prevented: false }]);
      expect(canceledProbe.nativeCalls).toEqual([]);

      await page.evaluate(() => window.location.reload());
      await confirmation.getByRole('button', { name: '放弃修改并离开', exact: true }).click();
      await expect(page.locator('.application')).toBeVisible();
      await expect(draft).toHaveValue(originalText);
      const acceptedProbe = await application.evaluate(
        () => Reflect.get(globalThis, 'workspaceReloadProbe') as ReloadProbe,
      );
      expect(acceptedProbe.events).toEqual([
        { name: 'will-prevent-unload', prevented: false },
        { name: 'will-prevent-unload', prevented: false },
        { name: 'did-start-navigation' },
        { name: 'did-navigate' },
      ]);
      expect(acceptedProbe.nativeCalls).toEqual([]);
      // 调试协议会通知两次被阻止的 beforeunload，不应出现 alert、confirm 或 prompt 弹框。
      expect(dialogNotifications).toEqual(['beforeunload', 'beforeunload']);
    } finally {
      await application.close();
    }
  }));
