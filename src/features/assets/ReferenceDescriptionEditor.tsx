import { uiText } from '../../renderer/i18n/text';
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

/**
 * 右键选择器挂靠的光标：位置取光标所在行的底部，光标移动时通知选择器跟着移动，
 * insert 总是插入到插入那一刻的光标处。
 */
export type CaretAnchor = {
  /** 光标所在行的左边和上下边（视口坐标），选择器放在这一行下面或上面，不遮住正在编辑的文字。 */
  position: () => { left: number; top: number; bottom: number };
  insert: (text: string) => void;
  /** 光标移动或内容变化时回调；返回取消订阅函数。 */
  subscribe: (listener: () => void) => () => void;
};

/** 描述仍以文字保存，引用标签作为不可拆分的行内节点编辑。 */
export function ReferenceDescriptionEditor({
  value,
  onChange,
  choices,
  disabled,
  label = uiText('画面描述'),
  placeholder = uiText('描述主体外貌、环境布局或道具细节，也可从简单描述扩写…'),
  emptyHint = uiText('上传参考图后输入 @ 引用'),
  menuLabel = uiText('选择参考图'),
  onContextMenu,
  onMentionOpen,
}: {
  value: string;
  onChange: (value: string) => void;
  choices: MentionChoice[];
  disabled: boolean;
  label?: string;
  placeholder?: string;
  emptyHint?: string;
  menuLabel?: string;
  /** 右键时由调用方打开自己的选择器，选择器挂靠在光标上。 */
  onContextMenu?: (anchor: CaretAnchor) => void;
  /** 双击引用标签时调用，参数是标签对应的引用 id；只读时也可用。 */
  onMentionOpen?: (id: string) => void;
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
  /** 右键点在选区以外时把光标移到右键处，和普通文本编辑器一致。 */
  function placeCaretAt(left: number, top: number) {
    if (!editor) return;
    const hit = editor.view.posAtCoords({ left, top });
    const { from, to } = editor.state.selection;
    if (hit && (hit.pos < from || hit.pos > to)) {
      editor.chain().focus().setTextSelection(hit.pos).run();
    } else {
      editor.commands.focus();
    }
  }

  function caretAnchor(current: NonNullable<typeof editor>): CaretAnchor {
    return {
      position: () => {
        const coords = current.view.coordsAtPos(current.state.selection.head);
        return { left: coords.left, top: coords.top, bottom: coords.bottom };
      },
      // 自定义片段是纯文本；保留换行和尖括号，不交给 HTML 解析。
      insert: (text) => {
        const nodes = text
          .split(/\r?\n/)
          .flatMap((line, index) => [
            ...(index ? [{ type: 'hardBreak' }] : []),
            ...(line ? [{ type: 'text', text: line }] : []),
          ]);
        current.chain().focus().insertContent(nodes).run();
      },
      subscribe: (listener) => {
        current.on('selectionUpdate', listener);
        current.on('update', listener);
        return () => {
          current.off('selectionUpdate', listener);
          current.off('update', listener);
        };
      },
    };
  }

  return (
    <div
      className={`reference-description-editor${onMentionOpen ? ' can-open-mentions' : ''}`}
      onDoubleClick={(event) => {
        if (!onMentionOpen) return;
        const mention = (event.target as HTMLElement).closest<HTMLElement>('[data-type="mention"]');
        const id = mention?.dataset.id;
        if (!id) return;
        event.preventDefault();
        onMentionOpen(id);
      }}
      onContextMenu={(event) => {
        if (!onContextMenu || !editor || disabled) return;
        event.preventDefault();
        placeCaretAt(event.clientX, event.clientY);
        onContextMenu(caretAnchor(editor));
      }}
    >
      <EditorContent editor={editor} />
      {menu &&
        createPortal(
          <div
            className="reference-mention-menu"
            role="listbox"
            aria-label={uiText(menuLabel)}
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
              <span>{choices.length ? uiText('没有匹配的引用') : uiText(emptyHint)}</span>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
