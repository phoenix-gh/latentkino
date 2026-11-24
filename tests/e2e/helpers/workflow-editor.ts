import type { Page } from '@playwright/test';

export function openWorkflowSection(
  page: Page,
  section: '常规设置' | '工作流' | '依赖模型' | '参数设置',
) {
  return page
    .getByRole('tablist', { name: '工作流编辑分类' })
    .getByRole('tab', { name: section, exact: true })
    .click();
}
