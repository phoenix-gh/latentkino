import { expect, type Locator } from '@playwright/test';

type OptionSelection = string | { label: string } | { value: string };

/** 操作用户实际看到的框架选项，不读取或修改隐藏表单控件。 */
export async function selectOption(control: Locator, selection: OptionSelection) {
  await control.click();
  const popup = control.page().getByRole('listbox');
  await expect(popup).toBeVisible();
  const option =
    typeof selection === 'object' && 'label' in selection
      ? popup.getByRole('option', { name: selection.label, exact: true })
      : popup.locator(
          `[role="option"][data-value="${(typeof selection === 'string' ? selection : selection.value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`,
        );
  await option.click();
  await expect(popup).toBeHidden();
  // 框架在关闭后的副作用中恢复焦点；先完成恢复，再允许下一步键盘操作。
  // 切换选项可能立即弹出草稿确认，此时焦点应留在确认框内。
  await expect
    .poll(async () => {
      if (await control.page().getByRole('alertdialog').isVisible()) return true;
      if (!(await control.count())) return true;
      return control.evaluate((element) => document.activeElement === element);
    })
    .toBe(true);
}

export async function readSelectOptions(control: Locator) {
  await control.click();
  const popup = control.page().getByRole('listbox');
  await expect(popup).toBeVisible();
  const options = await popup.getByRole('option').evaluateAll((elements) =>
    elements.map((element) => ({
      value: element.getAttribute('data-value') ?? '',
      label: element.textContent?.trim() ?? '',
      disabled: element.getAttribute('aria-disabled') === 'true',
    })),
  );
  await control.page().keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(control).toBeFocused();
  return options;
}
