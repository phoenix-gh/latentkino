/** Electron 会把阻止卸载交给主进程；这里不调用浏览器系统确认框。 */
export function protectUnsavedReload(
  target: EventTarget,
  hasUnsavedChanges: () => boolean,
  isUnloadAllowed: () => boolean,
) {
  function beforeUnload(event: Event) {
    if (!hasUnsavedChanges() || isUnloadAllowed()) return;
    event.preventDefault();
    event.returnValue = false;
  }

  target.addEventListener('beforeunload', beforeUnload);
  return () => target.removeEventListener('beforeunload', beforeUnload);
}
