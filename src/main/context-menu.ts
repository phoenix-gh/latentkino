import { Menu, type BrowserWindow, type ContextMenuParams } from 'electron';

/**
 * 主窗口的系统右键菜单。Electron 不提供默认右键菜单，这里按右键位置补上
 * 复制图片与文字编辑操作。界面内自定义了右键菜单的控件（如模板编辑器）会
 * 阻止默认行为，主进程不会再收到事件，两者不会同时出现。
 */

type MenuParams = Pick<
  ContextMenuParams,
  'x' | 'y' | 'mediaType' | 'hasImageContents' | 'isEditable' | 'selectionText'
> & {
  editFlags: Pick<
    ContextMenuParams['editFlags'],
    'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'
  >;
};

export type ContextMenuItem =
  | { type: 'separator' }
  | { type: 'action'; label: string; enabled: boolean; action: 'copyImage'; x: number; y: number }
  | {
      type: 'action';
      label: string;
      enabled: boolean;
      action: 'cut' | 'copy' | 'paste' | 'selectAll';
    };

/** 根据右键位置决定菜单项；返回空数组表示不弹出菜单。 */
export function contextMenuItems(params: MenuParams): ContextMenuItem[] {
  // 图片尚未加载出内容时无法复制，不提供菜单项。
  if (params.mediaType === 'image' && params.hasImageContents) {
    return [
      {
        type: 'action',
        label: '复制图片',
        enabled: true,
        action: 'copyImage',
        x: params.x,
        y: params.y,
      },
    ];
  }
  const flags = params.editFlags;
  if (params.isEditable) {
    return [
      { type: 'action', label: '剪切', enabled: flags.canCut, action: 'cut' },
      { type: 'action', label: '复制', enabled: flags.canCopy, action: 'copy' },
      { type: 'action', label: '粘贴', enabled: flags.canPaste, action: 'paste' },
      { type: 'separator' },
      { type: 'action', label: '全选', enabled: flags.canSelectAll, action: 'selectAll' },
    ];
  }
  if (params.selectionText.trim()) {
    return [{ type: 'action', label: '复制', enabled: flags.canCopy, action: 'copy' }];
  }
  return [];
}

export function attachContextMenu(window: BrowserWindow, translate: (source: string) => string) {
  const contents = window.webContents;
  contents.on('context-menu', (_event, params) => {
    const items = contextMenuItems(params);
    if (!items.length) return;
    const menu = Menu.buildFromTemplate(
      items.map((item) => {
        if (item.type === 'separator') return { type: 'separator' as const };
        return {
          label: translate(item.label),
          enabled: item.enabled,
          click: () => {
            if (item.action === 'copyImage') contents.copyImageAt(item.x, item.y);
            else contents[item.action]();
          },
        };
      }),
    );
    menu.popup({ window });
  });
}
