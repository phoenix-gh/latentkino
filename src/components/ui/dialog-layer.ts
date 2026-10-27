import * as React from 'react';
import type { Dialog } from '@base-ui/react/dialog';

type EscapeLayer = {
  id: string | null;
  handled: boolean;
};

const escapeLayers = new WeakMap<Event, EscapeLayer>();

export const DialogLayerContext = React.createContext<string | null>(null);

function getEscapeLayer(event: KeyboardEvent): EscapeLayer {
  const cached = escapeLayers.get(event);
  if (cached) return cached;

  const ownerDocument = (event.target as Node | null)?.ownerDocument ?? document;
  const popups = ownerDocument.querySelectorAll<HTMLElement>('[data-dialog-layer][data-open]');
  const layer: EscapeLayer = { id: null, handled: false };
  let highestZIndex = -Infinity;

  for (const popup of popups) {
    const style = ownerDocument.defaultView?.getComputedStyle(popup);
    if (!popup.getClientRects().length || style?.visibility === 'hidden') continue;
    const zIndex = Number.parseInt(style?.zIndex ?? '0', 10) || 0;
    if (zIndex < highestZIndex) continue;
    highestZIndex = zIndex;
    layer.id = popup.dataset.dialogLayer ?? null;
  }

  // 根级兄弟弹窗共享同一次按键的快照，顶层关闭后不能把同一 Escape 交给底层。
  escapeLayers.set(event, layer);
  return layer;
}

export function useDialogLayer(onOpenChange: Dialog.Root.Props['onOpenChange']) {
  const id = React.useId();

  function handleOpenChange(open: boolean, details: Dialog.Root.ChangeEventDetails) {
    if (!open && details.reason === 'escape-key') {
      const layer = getEscapeLayer(details.event);
      if (layer.id !== id || layer.handled) {
        details.cancel();
        return;
      }
      layer.handled = true;
    }
    onOpenChange?.(open, details);
  }

  return { id, handleOpenChange };
}
