import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import type { ReferenceImage } from '../../shared/domain';
import { descriptionToDocument, documentToDescription } from './reference-description';

type MentionChoice = { id: string; label: string };
type MentionMenu = {
  items: MentionChoice[];
  command: (item: MentionChoice) => void;
  selected: number;
  left: number;
  top: number;
};

/** 描述仍以文字保存，图片标签作为不可拆分的行内节点编辑。 */
export function ReferenceDescriptionEditor({
  value,
  onChange,
  references,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  references: ReferenceImage[];
  disabled: boolean;
}) {
  const referencesRef = useRef(references);
  const onChangeRef = useRef(onChange);
  const menuRef = useRef<MentionMenu | null>(null);
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  referencesRef.current = references;
  onChangeRef.current = onChange;
  function updateMenu(next: MentionMenu | null) {
    menuRef.current = next;
    setMenu(next);
  }
  function menuPosition(rect: DOMRect | null | undefined) {
    const left = Math.max(8, Math.min(rect?.left ?? 8, window.innerWidth - 220));
    const top = Math.max(8, Math.min((rect?.bottom ?? 8) + 6, window.innerHeight - 180));
    return { left, top };
  }
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        codeBlock: false,
        horizontalRule: false,
      }),
      Mention.configure({
        HTMLAttributes: { class: 'image-reference-mention' },
        suggestion: {
          allowedPrefixes: null,
          items: ({ query }) =>
            referencesRef.current
              .map((image, index) => ({ id: image.id, label: `图${index + 1}` }))
              .filter((image) => image.label.toLowerCase().includes(query.toLowerCase())),
          render: () => ({
            onStart: (props) =>
              updateMenu({
                items: props.items,
                command: props.command,
                selected: 0,
                ...menuPosition(props.clientRect?.()),
              }),
            onUpdate: (props) =>
              updateMenu({
                items: props.items,
                command: props.command,
                selected: 0,
                ...menuPosition(props.clientRect?.()),
              }),
            onExit: () => updateMenu(null),
            onKeyDown: ({ event }) => {
              const current = menuRef.current;
              if (!current) return false;
              if (event.key === 'Escape') {
                updateMenu(null);
                return true;
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (current.items.length)
                  updateMenu({
                    ...current,
                    selected:
                      (current.selected +
                        (event.key === 'ArrowDown' ? 1 : -1) +
                        current.items.length) %
                      current.items.length,
                  });
                return true;
              }
              if (event.key === 'Enter' && current.items[current.selected]) {
                current.command(current.items[current.selected]);
                return true;
              }
              return false;
            },
          }),
        },
      }),
    ],
    content: descriptionToDocument(value, references),
    editorProps: {
      attributes: {
        'aria-label': '画面描述',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-disabled': String(disabled),
        'data-placeholder': '描述主体外貌、环境布局或道具细节，也可从简单描述扩写…',
      },
    },
    onUpdate: ({ editor: instance }) =>
      onChangeRef.current(documentToDescription(instance.getJSON())),
  });
  useEffect(() => {
    if (!editor) return;
    editor.view.dom.setAttribute('aria-disabled', String(disabled));
    editor.setEditable(!disabled, false);
  }, [editor, disabled]);
  useEffect(() => {
    const document = descriptionToDocument(value, references);
    if (editor && documentToDescription(editor.getJSON()) !== documentToDescription(document))
      editor.commands.setContent(document, { emitUpdate: false });
  }, [editor, value, references]);
  return (
    <div className="reference-description-editor">
      <EditorContent editor={editor} />
      {menu &&
        createPortal(
          <div
            className="reference-mention-menu"
            role="listbox"
            aria-label="选择参考图"
            style={{ left: menu.left, top: menu.top }}
          >
            {menu.items.length ? (
              menu.items.map((item, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === menu.selected}
                  key={item.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => menu.command(item)}
                >
                  @{item.label}
                </button>
              ))
            ) : (
              <span>{references.length ? '没有匹配的参考图' : '上传参考图后输入 @ 引用'}</span>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
