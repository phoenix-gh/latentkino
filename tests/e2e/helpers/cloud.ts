import type { Page } from '@playwright/test';

export async function chooseCloudProvider(
  page: Page,
  provider: '仙宫云' | 'Google Colab' | 'RunningHub',
) {
  await page.getByRole('button', { name: '添加实例', exact: true }).click();
  await page.getByRole('menuitem', { name: provider, exact: true }).click();
}
