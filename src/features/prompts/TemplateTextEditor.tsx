import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Textarea } from '../../components/ui/textarea';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { PromptInsertBrowser } from './PromptInsertBrowser';
import { buildTemplateEditorContext } from './placeholder-catalog';
import type { TemplateEditorContext, TemplatePreviewProvider } from './editor-types';
import './prompt-tools.css';

type EditorProps = React.ComponentProps<'textarea'> & {
  editorContext?: TemplateEditorContext;
  previewProvider?: TemplatePreviewProvider;
};
type Bookmark = { start: number; end: number; value: string };

/** 编辑框始终保留原生文本编辑能力；浮层只持有选区书签，不持久化草稿。 */
export function TemplateTextEditor({
  editorContext,
  previewProvider,
  ref,
  onChange,
  onSelect,
  onFocus,
  onBlur,
  onContextMenu,
  onMouseDown,
  ...props
}: EditorProps) {
  const [browser, setBrowser] = useState<'placeholders' | 'fragments'>();
  const [selectedToken, setSelectedToken] = useState<string>();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [fragmentDraft, setFragmentDraft] = useState<string>();
  const [fragmentName, setFragmentName] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const bookmark = useRef<Bookmark>({ start: 0, end: 0, value: String(props.value ?? '') });
  const context =
    editorContext ?? buildTemplateEditorContext(uiText('未指定环节'), { allowedVariables: [] });
  const label = String(props['aria-label'] ?? uiText('模板正文'));
  const toolbarLabel = label
    .replace(/模板/g, uiText('正文'))
    .replace(/规范/g, uiText('指南'))
    .replace(/片段正文/g, uiText('片段内容'));
  const editable = !props.readOnly && !props.disabled;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  function rememberSelection() {
    const element = textarea.current;
    if (element)
      bookmark.current = {
        start: element.selectionStart,
        end: element.selectionEnd,
        value: element.value,
      };
  }

  function assignRef(element: HTMLTextAreaElement | null) {
    textarea.current = element;
    if (typeof ref === 'function') ref(element);
    else if (ref) ref.current = element;
  }

  function restoreSelection() {
    const element = textarea.current;
    if (!element?.isConnected) return undefined;
    element.focus();
    const saved = bookmark.current;
    // 外部切换内容时不使用旧对象的选区；正文相同才恢复原始光标。
    const start = element.value === saved.value ? saved.start : element.value.length;
    const end = element.value === saved.value ? saved.end : element.value.length;
    element.setSelectionRange(start, end);
    return element;
  }

  function insertText(text: string) {
    setBrowser(undefined);
    setMenu(undefined);
    // 等待弹层释放焦点后插入，Chromium 原生编辑命令会保留撤销栈。
    requestAnimationFrame(() => {
      const element = restoreSelection();
      if (!element) return;
      if (!document.execCommand('insertText', false, text)) {
        element.setRangeText(text, element.selectionStart, element.selectionEnd, 'end');
        onChange?.({
          target: element,
          currentTarget: element,
        } as React.ChangeEvent<HTMLTextAreaElement>);
      }
      rememberSelection();
    });
  }

  function openBrowser(tab: 'placeholders' | 'fragments') {
    const saved = bookmark.current;
    const token = [...saved.value.matchAll(/\{\{([\s\S]*?)\}\}/g)].find(
      (match) => match.index <= saved.start && match.index + match[0].length >= saved.end,
    );
    setSelectedToken(token?.[1].trim());
    setMenu(undefined);
    setBrowser(tab);
  }

  async function clipboardAction(action: 'copy' | 'cut' | 'paste') {
    setNotice('');
    setMenu(undefined);
    const saved = bookmark.current;
    try {
      if (action === 'paste') insertText(await navigator.clipboard.readText());
      else {
        await navigator.clipboard.writeText(saved.value.slice(saved.start, saved.end));
        if (action === 'cut') insertText('');
        else requestAnimationFrame(restoreSelection);
      }
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function saveSelection() {
    const saved = bookmark.current;
    setMenu(undefined);
    setFragmentName('');
    setError('');
    setFragmentDraft(saved.value.slice(saved.start, saved.end));
  }

  return (
    <div className="template-text-editor">
      {editable ? (
        <div className="template-editor-toolbar">
          <Button
            small
            aria-label={uiText('插入到{0}', toolbarLabel)}
            onMouseDown={(event) => {
              event.preventDefault();
              rememberSelection();
            }}
            onClick={() => openBrowser('placeholders')}
          >
            {uiText('插入 · 占位符 / 片段')}
          </Button>
          <Button
            small
            aria-label={uiText('将{0}选中文字另存为片段', toolbarLabel)}
            onMouseDown={(event) => {
              event.preventDefault();
              rememberSelection();
            }}
            onClick={saveSelection}
          >
            {uiText('选中文字另存为片段')}
          </Button>
        </div>
      ) : null}
      <Textarea
        {...props}
        ref={assignRef}
        onChange={onChange}
        onMouseDown={(event) => {
          if (event.button === 2) {
            rememberSelection();
            event.preventDefault();
          }
          onMouseDown?.(event);
        }}
        onSelect={(event) => {
          rememberSelection();
          onSelect?.(event);
        }}
        onFocus={(event) => {
          rememberSelection();
          onFocus?.(event);
        }}
        onBlur={(event) => {
          rememberSelection();
          onBlur?.(event);
        }}
        onContextMenu={(event) => {
          onContextMenu?.(event);
          if (!editable || event.defaultPrevented) return;
          event.preventDefault();
          rememberSelection();
          setMenu({
            x: Math.max(4, Math.min(event.clientX, window.innerWidth - 245)),
            y: Math.max(4, Math.min(event.clientY, window.innerHeight - 300)),
          });
        }}
      />
      {menu
        ? createPortal(
            <div
              role="menu"
              aria-label={uiText('模板编辑菜单')}
              className="template-context-menu"
              style={{ left: menu.x, top: menu.y, pointerEvents: 'auto' }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button role="menuitem" onClick={() => openBrowser('placeholders')}>
                {uiText('查看光标处占位符说明')}
              </button>
              <button role="menuitem" onClick={() => openBrowser('placeholders')}>
                {uiText('插入占位符')}
              </button>
              <button role="menuitem" onClick={() => openBrowser('fragments')}>
                {uiText('插入提示词片段')}
              </button>
              <button
                role="menuitem"
                disabled={bookmark.current.start === bookmark.current.end}
                onClick={saveSelection}
              >
                {uiText('选中文字另存为片段')}
              </button>
              <hr />
              <button role="menuitem" onClick={() => void clipboardAction('copy')}>
                {uiText('复制')}
              </button>
              <button role="menuitem" onClick={() => void clipboardAction('cut')}>
                {uiText('剪切')}
              </button>
              <button role="menuitem" onClick={() => void clipboardAction('paste')}>
                {uiText('粘贴')}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined);
                  const element = restoreSelection();
                  element?.select();
                  rememberSelection();
                }}
              >
                {uiText('全选')}
              </button>
            </div>,
            document.body,
          )
        : null}
      {browser ? (
        <PromptInsertBrowser
          context={context}
          template={String(props.value ?? '')}
          initialTab={browser}
          initialKey={selectedToken}
          previewProvider={previewProvider}
          onInsert={insertText}
          onClose={() => {
            setBrowser(undefined);
            requestAnimationFrame(restoreSelection);
          }}
        />
      ) : null}
      {fragmentDraft !== undefined ? (
        <Modal title={uiText('选中文字另存为片段')} onClose={() => setFragmentDraft(undefined)}>
          <Field label={uiText('片段名称')}>
            <input value={fragmentName} onChange={(event) => setFragmentName(event.target.value)} />
          </Field>
          <Field label={uiText('片段正文')}>
            <Textarea
              rows={5}
              value={fragmentDraft}
              onChange={(event) => setFragmentDraft(event.target.value)}
            />
          </Field>
          {error ? <p role="alert">{error}</p> : null}
          <div className="modal-actions">
            <Button onClick={() => setFragmentDraft(undefined)}>{uiText('取消')}</Button>
            <Button
              primary
              disabled={!fragmentName.trim() || !fragmentDraft.trim()}
              onClick={async () => {
                setNotice('');
                setError('');
                try {
                  await unwrap(
                    window.studio.promptFragments.save({
                      name: fragmentName,
                      content: fragmentDraft,
                    }),
                  );
                  setFragmentDraft(undefined);
                  setNotice(uiText('已保存为提示词片段。'));
                } catch (failure) {
                  setError(failure instanceof Error ? failure.message : String(failure));
                }
              }}
            >
              {uiText('保存片段')}
            </Button>
          </div>
        </Modal>
      ) : null}
      <NoticeToast message={notice} />
    </div>
  );
}
