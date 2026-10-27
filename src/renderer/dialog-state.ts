export interface ConfirmationOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ConfirmationRequest {
  id: number;
  message: string;
  title: string;
  confirmLabel: string;
  cancelLabel: string;
}

interface PendingConfirmation {
  request: ConfirmationRequest;
  complete: (confirmed: boolean) => void;
}

const confirmations: PendingConfirmation[] = [];
const listeners = new Set<() => void>();
const unsavedChecks = new Set<() => boolean>();
let nextConfirmationId = 0;

function notifyListeners() {
  for (const listener of listeners) listener();
}

/** 确认异步完成，只有明确选择确认才允许调用方执行后续业务。 */
export function confirmAction(
  message: string,
  options: ConfirmationOptions = {},
): Promise<boolean> {
  return new Promise((complete) => {
    confirmations.push({
      request: {
        id: ++nextConfirmationId,
        message,
        title: options.title ?? '确认操作',
        confirmLabel: options.confirmLabel ?? '确认',
        cancelLabel: options.cancelLabel ?? '取消',
      },
      complete,
    });
    if (confirmations.length === 1) notifyListeners();
  });
}

export function getConfirmation(): ConfirmationRequest | null {
  return confirmations[0]?.request ?? null;
}

export function subscribeConfirmations(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resolveConfirmation(id: number, confirmed: boolean) {
  // 旧弹窗的关闭事件可能晚于下一项请求，必须按编号匹配。
  if (confirmations[0]?.request.id !== id) return;
  const pending = confirmations.shift()!;
  pending.complete(confirmed);
  notifyListeners();
}

export function cancelConfirmations() {
  const pending = confirmations.splice(0);
  for (const confirmation of pending) confirmation.complete(false);
  notifyListeners();
}

/** 多个编辑器独立登记未保存状态，关闭或刷新时统一检查。 */
export function registerUnsavedChanges(check: () => boolean): () => void {
  unsavedChecks.add(check);
  return () => {
    unsavedChecks.delete(check);
  };
}

export function hasUnsavedChanges(): boolean {
  return [...unsavedChecks].some((check) => check());
}
