import { uiError } from './i18n/text';
import { useEffect } from 'react';
import { toast } from 'sonner';

interface NoticeToastAction {
  label: string;
  onClick: () => void;
}

/** 操作反馈使用短暂浮动提示，避免挤占页面内容和编辑区域。 */
export function NoticeToast({ message, action }: { message: string; action?: NoticeToastAction }) {
  useEffect(() => {
    if (!message) return;
    const toastId = toast(uiError(message), {
      duration: 3500,
      ...(action ? { action: { label: action.label, onClick: action.onClick } } : {}),
    });
    return () => {
      toast.dismiss(toastId);
    };
  }, [message, action]);
  return null;
}
