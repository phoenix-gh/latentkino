import { expect, test, type ElectronApplication } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

async function sendReloadShortcut(application: ElectronApplication, shortcut: 'F5' | 'Ctrl+R') {
  await application.evaluate(({ BrowserWindow }, key) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const keyCode = key === 'F5' ? 'F5' : 'R';
    const modifiers: 'control'[] = key === 'F5' ? [] : ['control'];
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  }, shortcut);
}

for (const shortcut of ['F5', 'Ctrl+R'] as const) {
  test(`${shortcut} refreshes clean content and preserves an unsaved draft after cancellation`, async () =>
    withContinuousFixture(async (fixture) => {
      test.setTimeout(60000);
      const application = await launchDesktop(fixture.root);
      try {
        const page = await application.firstWindow();
        const draft = page.getByLabel('文字创意', { exact: true });
        const originalText = await draft.inputValue();
        await page.evaluate(() => Reflect.set(window, '__shortcutDocument', 'before-clean-reload'));
        const cleanNavigation = page.waitForEvent(
          'framenavigated',
          (frame) => frame === page.mainFrame(),
        );
        await sendReloadShortcut(application, shortcut);
        await cleanNavigation;
        await expect(page.locator('.application')).toBeVisible();
        expect(
          await page.evaluate(() => Reflect.get(window, '__shortcutDocument')),
        ).toBeUndefined();
        await expect(draft).toHaveValue(originalText);

        const unsavedText = `${originalText}\n${shortcut} 未保存快捷键回归`;
        await draft.fill(unsavedText);
        await expect(page.locator('.header-right')).toContainText('有未保存修改');
        await page.evaluate(() => Reflect.set(window, '__shortcutDocument', 'draft-document'));
        await sendReloadShortcut(application, shortcut);
        const confirmation = page.getByRole('alertdialog');
        await expect(confirmation).toContainText('当前内容尚未保存');
        await confirmation.getByRole('button', { name: '继续编辑', exact: true }).click();
        await expect(confirmation).toHaveCount(0);
        await expect(draft).toHaveValue(unsavedText);
        expect(await page.evaluate(() => Reflect.get(window, '__shortcutDocument'))).toBe(
          'draft-document',
        );

        await sendReloadShortcut(application, shortcut);
        const acceptedNavigation = page.waitForEvent(
          'framenavigated',
          (frame) => frame === page.mainFrame(),
        );
        await confirmation.getByRole('button', { name: '放弃修改并离开', exact: true }).click();
        await acceptedNavigation;
        await expect(page.locator('.application')).toBeVisible();
        expect(
          await page.evaluate(() => Reflect.get(window, '__shortcutDocument')),
        ).toBeUndefined();
        await expect(draft).toHaveValue(originalText);
      } finally {
        await application.close();
      }
    }));
}
