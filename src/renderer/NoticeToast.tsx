import { useEffect } from 'react';
import { toast } from 'sonner';

/** 操作反馈使用短暂浮动提示，避免挤占页面内容和编辑区域。 */
export function NoticeToast({ message }: { message: string }) {
  useEffect(() => {
    if (!message) return;
    const toastId = toast(message, { duration: 3500 });
    return () => {
      toast.dismiss(toastId);
    };
  }, [message]);
  return null;
}
