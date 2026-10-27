import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import {
  cancelConfirmations,
  getConfirmation,
  resolveConfirmation,
  subscribeConfirmations,
  type ConfirmationRequest,
} from './dialog-state';

export { confirmAction, hasUnsavedChanges, registerUnsavedChanges } from './dialog-state';

function ConfirmationDialog({ request }: { request: ConfirmationRequest }) {
  const previousFocus = useRef(document.activeElement as HTMLElement | null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);

  function cancel() {
    resolveConfirmation(request.id, false);
  }

  function restoreFocus() {
    return previousFocus.current?.isConnected ? previousFocus.current : false;
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <AlertDialogContent
        initialFocus={cancelButton}
        finalFocus={restoreFocus}
        onBackdropClick={cancel}
      >
        <AlertDialogTitle>{request.title}</AlertDialogTitle>
        <AlertDialogDescription className="max-h-[55dvh] overflow-y-auto whitespace-pre-line">
          {request.message}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelButton} onClick={cancel}>
            {request.cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => resolveConfirmation(request.id, true)}>
            {request.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 单一宿主管理确认队列，卸载时将所有未决操作视为取消。 */
export function DialogHost() {
  const request = useSyncExternalStore(subscribeConfirmations, getConfirmation, () => null);
  useEffect(() => () => cancelConfirmations(), []);
  return request ? <ConfirmationDialog key={request.id} request={request} /> : null;
}
