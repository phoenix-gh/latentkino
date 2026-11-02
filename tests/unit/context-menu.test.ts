import { expect, test } from 'vitest';
import { contextMenuItems } from '../../src/main/context-menu';

const base = {
  x: 10,
  y: 20,
  mediaType: 'none' as const,
  hasImageContents: false,
  isEditable: false,
  selectionText: '',
  editFlags: {
    canCut: false,
    canCopy: false,
    canPaste: false,
    canSelectAll: false,
  },
};

function labels(items: ReturnType<typeof contextMenuItems>) {
  return items.map((item) => (item.type === 'separator' ? '-' : item.label));
}

test('右键图片时提供复制图片', () => {
  const items = contextMenuItems({ ...base, mediaType: 'image', hasImageContents: true });
  expect(labels(items)).toEqual(['复制图片']);
  expect(items[0]).toMatchObject({ action: 'copyImage', x: 10, y: 20 });
});

test('图片未加载完成时不提供复制图片', () => {
  expect(contextMenuItems({ ...base, mediaType: 'image', hasImageContents: false })).toEqual([]);
});

test('右键输入框时按可用状态提供编辑操作', () => {
  const items = contextMenuItems({
    ...base,
    isEditable: true,
    editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true },
  });
  expect(labels(items)).toEqual(['剪切', '复制', '粘贴', '-', '全选']);
  expect(items.map((item) => item.type !== 'separator' && item.enabled)).toEqual([
    false,
    false,
    true,
    false,
    true,
  ]);
});

test('右键选中的普通文字时只提供复制', () => {
  const items = contextMenuItems({
    ...base,
    selectionText: '镜头一',
    editFlags: { ...base.editFlags, canCopy: true },
  });
  expect(labels(items)).toEqual(['复制']);
});

test('空白处右键不弹出菜单', () => {
  expect(contextMenuItems(base)).toEqual([]);
});
