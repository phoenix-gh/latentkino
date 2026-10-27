import { expect, type Page } from '@playwright/test';

/** 段落提示词分两步：先写中文描述，再用当前选择的适配器改写为最终提示词。 */
export async function writeSegmentPrompt(page: Page) {
  await page.getByRole('button', { name: '写中文描述', exact: true }).click();
  await expect(page.getByLabel('中文描述', { exact: true })).not.toHaveValue('');
  await page.getByRole('button', { name: '适配为最终提示词', exact: true }).click();
}
