import {
  dialog,
  type BrowserWindow,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { FileDialogOptions, FileSelection } from '../shared/desktop-dialogs';

/** 文件导航、新建目录与覆盖确认由系统负责，应用仅转换业务选项及保存目标后缀。 */
export async function chooseNativeFiles(
  window: BrowserWindow,
  options: FileDialogOptions,
  signal?: AbortSignal,
  translate: (source: string) => string = (source) => source,
): Promise<FileSelection | null> {
  if (window.isDestroyed() || signal?.aborted) return null;
  const extensions = options.extensions?.map((extension) =>
    extension.replace(/^\./, '').toLowerCase(),
  );
  const filters = extensions?.length ? [{ name: translate('支持的文件'), extensions }] : undefined;

  if (options.kind === 'save') {
    const saveOptions: SaveDialogOptions = {
      title: translate(options.title),
      defaultPath: options.defaultName
        ? join(options.initialPath ?? '', options.defaultName)
        : options.initialPath,
      filters,
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    while (!window.isDestroyed() && !signal?.aborted) {
      const selected = await dialog.showSaveDialog(window, saveOptions);
      if (selected.canceled || !selected.filePath || window.isDestroyed() || signal?.aborted)
        return null;
      const extension = extensions?.find((candidate) => candidate !== '*');
      const targetPath =
        extension && !extname(selected.filePath)
          ? `${selected.filePath}.${extension}`
          : selected.filePath;
      if (targetPath !== selected.filePath && existsSync(targetPath)) {
        // 补后缀可能指向另一个已存在的文件，必须让系统确认真正将覆盖的完整路径。
        saveOptions.defaultPath = targetPath;
        continue;
      }
      return { paths: [targetPath], overwrite: existsSync(targetPath) };
    }
    return null;
  }

  const properties: OpenDialogOptions['properties'] =
    options.kind === 'directory' ? ['openDirectory'] : ['openFile'];
  if (options.kind === 'open' && options.multiple) properties.push('multiSelections');
  const selected = await dialog.showOpenDialog(window, {
    title: translate(options.title),
    defaultPath: options.initialPath,
    ...(options.kind === 'directory' ? {} : { filters }),
    properties,
  });
  return selected.canceled || !selected.filePaths.length || window.isDestroyed() || signal?.aborted
    ? null
    : { paths: selected.filePaths, overwrite: false };
}
