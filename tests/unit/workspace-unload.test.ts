import { describe, expect, it } from 'vitest';
import { protectUnsavedReload } from '../../src/renderer/workspace-unload';

describe('renderer initiated reload protection', () => {
  it('blocks an unsaved renderer reload without opening a browser confirmation', () => {
    const target = new EventTarget();
    const removeGuard = protectUnsavedReload(
      target,
      () => true,
      () => false,
    );
    const event = new Event('beforeunload', { cancelable: true });

    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(event.returnValue).toBe(false);
    removeGuard();
  });

  it('only allows an explicitly approved unload and removes its own listener', () => {
    const target = new EventTarget();
    let allowed = false;
    const removeGuard = protectUnsavedReload(
      target,
      () => true,
      () => allowed,
    );
    const blocked = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);

    allowed = true;
    const approved = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(approved);
    expect(approved.defaultPrevented).toBe(false);

    allowed = false;
    removeGuard();
    const afterCleanup = new Event('beforeunload', { cancelable: true });
    target.dispatchEvent(afterCleanup);
    expect(afterCleanup.defaultPrevented).toBe(false);
  });

  it('does not prevent a clean workspace from unloading', () => {
    const target = new EventTarget();
    const removeGuard = protectUnsavedReload(
      target,
      () => false,
      () => false,
    );
    const event = new Event('beforeunload', { cancelable: true });

    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    removeGuard();
  });
});
