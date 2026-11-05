import { useEffect, useRef } from 'react';
import { Extension, Node, type JSONContent } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * H3 的字段名：首尾帧类型的三段式与参考生视频的六段式。
 * 只在行首且紧跟冒号时算字段，正文里的 summary 等普通单词不标。
 */
const TOKEN_PATTERN =
  /^(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)(?=\s*:)|\[[^\]\n]{1,40}\]|【[^】\n]{1,40}】|<\/?[A-Za-z][A-Za-z0-9_ ]{0,40}>|<图片\s*\d+>|\(S\d+\)/gim;

function tokenKind(token: string) {
  if (/^[a-z_]+$/i.test(token)) return 'section';
  if (/^\[(shot\s*\d+|镜头\s*\d+)\]$/i.test(token)) return 'shot';
  if (/^<(picture\s*\d+|图片\s*\d+|video\s*\d+|audio\s*\d+)>$/i.test(token)) return 'reference';
  if (/^<\/?d>$|^\(S\d+\)$/i.test(token)) return 'dialogue';
  return 'tag';
}

const PromptDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: 'codeBlock',
});

const PromptHighlights = Extension.create({
  name: 'promptHighlights',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            const highlights: Decoration[] = [];
            state.doc.descendants((node, position) => {
              if (!node.isText || !node.text) return;
              for (const match of node.text.matchAll(TOKEN_PATTERN)) {
                highlights.push(
                  Decoration.inline(
                    position + match.index,
                    position + match.index + match[0].length,
                    {
                      class: `board-prompt-token is-${tokenKind(match[0])}`,
                    },
                  ),
                );
              }
            });
            return DecorationSet.create(state.doc, highlights);
          },
        },
      }),
    ];
  },
});

function promptDocument(value: string): JSONContent {
  return {
    type: 'doc',
    content: [
      { type: 'codeBlock', ...(value ? { content: [{ type: 'text', text: value }] } : {}) },
    ],
  };
}

/** 用同一份可编辑文本显示高亮，保存及复制均保留原始提示词。 */
export function PromptTextEditor({
  value,
  onChange,
  disabled,
  placeholder,
  'aria-label': label,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  'aria-label': string;
}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        document: false,
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        horizontalRule: false,
        hardBreak: false,
      }),
      PromptDocument,
      PromptHighlights,
    ],
    content: promptDocument(value),
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': label,
        'aria-multiline': 'true',
        spellcheck: 'false',
        'data-placeholder': placeholder ?? '',
      },
      handlePaste(view, event) {
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return false;
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, '\n')));
        return true;
      },
    },
    onUpdate: ({ editor: instance }) => onChangeRef.current(instance.getText()),
  });
  useEffect(() => {
    if (!editor) return;
    editor.view.dom.setAttribute('aria-disabled', String(!!disabled));
    editor.setEditable(!disabled, false);
  }, [editor, disabled]);
  useEffect(() => {
    if (editor) editor.view.dom.setAttribute('data-empty', String(!value));
    if (editor && editor.getText() !== value)
      editor.commands.setContent(promptDocument(value), { emitUpdate: false });
  }, [editor, value]);
  return <EditorContent className="board-prompt-editor" editor={editor} />;
}
