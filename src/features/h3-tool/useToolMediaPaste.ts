import { useEffect, useEffectEvent, useRef } from 'react';
import { unwrap } from '../../renderer/ui';

/** 只在当前工具页接管文件粘贴，纯文本继续交给原来的输入框或富文本编辑器。 */
export function useToolMediaPaste(options: {
  disabled: boolean;
  pickerSelector?: string;
  onFiles: (files: File[]) => Promise<void>;
  onError: (message: string) => void;
}) {
  const inFlight = useRef(false);
  const handlePaste = useEffectEvent((event: ClipboardEvent) => {
    const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    const dialog = dialogs[dialogs.length - 1];
    if (dialog && !(options.pickerSelector && dialog.querySelector(options.pickerSelector))) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (inFlight.current || options.disabled) {
      options.onError('请在当前操作完成后粘贴素材。');
      return;
    }
    inFlight.current = true;
    void options
      .onFiles(files)
      .catch((error: unknown) => {
        options.onError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        inFlight.current = false;
      });
  });
  useEffect(() => {
    const listener = (event: ClipboardEvent) => handlePaste(event);
    document.addEventListener('paste', listener, true);
    return () => document.removeEventListener('paste', listener, true);
  }, []);
}

export async function importPastedFiles(
  files: File[],
  toolKind: 'h3-image' | 'h3-video',
  recordId?: string,
) {
  const clipboardFiles = [];
  for (const file of files) {
    // 资源管理器中的文件直接按路径导入，大视频无需经过渲染进程复制。截图只有内存数据。
    const path = window.studio.desktop.filePath(file);
    if (path) clipboardFiles.push({ path });
    else clipboardFiles.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return unwrap(window.studio.h3Tool.importMedia({ clipboardFiles, toolKind, recordId }));
}
