import type { ElectronApplication } from '@playwright/test';

type OpenDialogResponse = { canceled: boolean; filePaths: string[] };
type SaveDialogResponse = { canceled: boolean; filePath: string };

export type NativeDialogCall = {
  kind: 'open' | 'save';
  parentWindowId?: number;
  options: Record<string, unknown>;
};

type NativeDialogMocks = {
  openResponses: OpenDialogResponse[];
  saveResponses: SaveDialogResponse[];
  calls: NativeDialogCall[];
};

type NativeDialogGlobal = typeof globalThis & { nativeDialogMocks?: NativeDialogMocks };

/** 仅替换原生文件窗口的返回值，保留主进程校验、runner 导入和实际文件复制。 */
async function installNativeDialogMocks(application: ElectronApplication) {
  await application.evaluate(({ dialog }) => {
    const environment = globalThis as NativeDialogGlobal;
    if (environment.nativeDialogMocks) return;
    const state: NativeDialogMocks = { openResponses: [], saveResponses: [], calls: [] };
    environment.nativeDialogMocks = state;
    dialog.showOpenDialog = async (...argumentsList: unknown[]) => {
      const options = argumentsList.at(-1) as Record<string, unknown>;
      const parent = argumentsList.length > 1 ? (argumentsList[0] as { id: number }) : undefined;
      state.calls.push({ kind: 'open', parentWindowId: parent?.id, options });
      const response = state.openResponses.shift();
      if (!response) throw new Error('测试没有配置本次原生打开对话框的返回值。');
      return response;
    };
    dialog.showSaveDialog = async (...argumentsList: unknown[]) => {
      const options = argumentsList.at(-1) as Record<string, unknown>;
      const parent = argumentsList.length > 1 ? (argumentsList[0] as { id: number }) : undefined;
      state.calls.push({ kind: 'save', parentWindowId: parent?.id, options });
      const response = state.saveResponses.shift();
      if (!response) throw new Error('测试没有配置本次原生保存对话框的返回值。');
      return response;
    };
  });
}

export async function queueOpenDialog(
  application: ElectronApplication,
  response: { paths?: string[]; canceled?: boolean },
) {
  await installNativeDialogMocks(application);
  await application.evaluate((_electron, selected) => {
    (globalThis as NativeDialogGlobal).nativeDialogMocks!.openResponses.push({
      canceled: selected.canceled ?? false,
      filePaths: selected.paths ?? [],
    });
  }, response);
}

export async function queueSaveDialog(
  application: ElectronApplication,
  response: { path?: string; canceled?: boolean },
) {
  await installNativeDialogMocks(application);
  await application.evaluate((_electron, selected) => {
    (globalThis as NativeDialogGlobal).nativeDialogMocks!.saveResponses.push({
      canceled: selected.canceled ?? false,
      filePath: selected.path ?? '',
    });
  }, response);
}

export async function getNativeDialogCalls(application: ElectronApplication) {
  return application.evaluate(
    () => (globalThis as NativeDialogGlobal).nativeDialogMocks?.calls ?? [],
  );
}
