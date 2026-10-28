import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import {
  descriptionToDocument,
  documentToDescription,
  type MentionChoice,
} from './reference-description';
import './images.css';
type MentionMenu = {
  items: MentionChoice[];
  command: (item: MentionChoice) => void;
  selected: number;
  left: number;
  top: number;
};

/** 描述仍以文字保存，引用标签作为不可拆分的行内节点编辑。 */
export function ReferenceDescriptionEditor({
  value,
  onChange,
  choices,
  disabled,
  label = '画面描述',
  placeholder = '描述主体外貌、环境布局或道具细节，也可从简单描述扩写…',
  emptyHint = '上传参考图后输入 @ 引用',
  menuLabel = '选择参考图',
}: {
  value: string;
  onChange: (value: string) => void;
  choices: MentionChoice[];
  disabled: boolean;
  label?: string;
  placeholder?: string;
  emptyHint?: string;
  menuLabel?: string;
}) {
  const choicesRef = useRef(choices);
  const onChangeRef = useRef(onChange);
  const menuRef = useRef<MentionMenu | null>(null);
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  choicesRef.current = choices;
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
            choicesRef.current.filter((choice) =>
              choice.label.toLowerCase().includes(query.toLowerCase()),
            ),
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
    content: descriptionToDocument(value, choices),
    editorProps: {
      attributes: {
        'aria-label': label,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-disabled': String(disabled),
        'data-placeholder': placeholder,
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
    const document = descriptionToDocument(value, choices);
    if (editor && documentToDescription(editor.getJSON()) !== documentToDescription(document))
      editor.commands.setContent(document, { emitUpdate: false });
  }, [editor, value, choices]);
  return (
    <div className="reference-description-editor">
      <EditorContent editor={editor} />
      {menu &&
        createPortal(
          <div
            className="reference-mention-menu"
            role="listbox"
            aria-label={menuLabel}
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
              <span>{choices.length ? '没有匹配的引用' : emptyHint}</span>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
