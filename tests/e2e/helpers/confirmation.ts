import { expect, type Page } from '@playwright/test';

export async function answerConfirmation(page: Page, confirmed: boolean) {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('button', {
      name: confirmed ? /^(确认|放弃修改并离开)$/ : /^(取消|继续编辑)$/,
    })
    .click();
  await expect(dialog).toHaveCount(0);
}
