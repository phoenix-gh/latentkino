import { uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import React, { useEffect, useState } from 'react';
import { Button, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { TemplateTextEditor } from './TemplateTextEditor';
import { buildFragmentEditorContext } from './placeholder-catalog';
import { Input } from '../../components/ui/input';
import type { PromptFragment } from './editor-types';

const EMPTY_DRAFT = { name: '', content: '', tags: '', description: '' };

export function PromptFragmentLibrary({
  onDirtyChange,
}: {
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [fragments, setFragments] = useState<PromptFragment[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const selected = fragments.find((fragment) => fragment.id === selectedId);
  const original = selected
    ? {
        name: selected.name,
        content: selected.content,
        tags: selected.tags.join(', '),
        description: selected.description,
      }
    : EMPTY_DRAFT;
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  const visible = fragments.filter((fragment) =>
    [fragment.name, fragment.content]
      .join('\n')
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  const editorContext = buildFragmentEditorContext();

  useEffect(() => {
    void unwrap(window.studio.promptFragments.list())
      .then(setFragments)
      .catch((failure: Error) => setError(failure.message));
  }, []);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  async function choose(fragment?: PromptFragment, copy = false) {
    if (dirty && !(await confirmAction(uiText('片段有未保存修改，放弃并切换？')))) return;
    setSelectedId(copy ? '' : (fragment?.id ?? ''));
    setDraft(
      fragment
        ? {
            name: fragment.name + (copy ? ' 副本' : ''),
            content: fragment.content,
            tags: fragment.tags.join(', '),
            description: fragment.description,
          }
        : EMPTY_DRAFT,
    );
    setError('');
  }

  async function save() {
    setNotice('');
    setError('');
    try {
      const saved = await unwrap(
        window.studio.promptFragments.save({
          id: selected?.id,
          expectedRevision: selected?.revision,
          name: draft.name,
          content: draft.content,
          tags: draft.tags.split(/[,，]/),
          description: draft.description,
        }),
      );
      setFragments(await unwrap(window.studio.promptFragments.list()));
      setSelectedId(saved.id);
      setDraft({
        name: saved.name,
        content: saved.content,
        tags: saved.tags.join(', '),
        description: saved.description,
      });
      setNotice(uiText('提示词片段已保存。'));
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function remove() {
    if (
      !selected ||
      !(await confirmAction(uiText('删除片段「{0}」？已经插入的文字保持原样。', selected.name)))
    )
      return;
    setNotice('');
    setError('');
    try {
      await unwrap(
        window.studio.promptFragments.remove({
          id: selected.id,
          expectedRevision: selected.revision,
        }),
      );
      setFragments(await unwrap(window.studio.promptFragments.list()));
      setSelectedId('');
      setDraft(EMPTY_DRAFT);
      setNotice(uiText('片段已删除。'));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  return (
    <section
      className="prompt-fragment-library prompt-template-browser"
      aria-label={uiText('提示词片段')}
    >
      <nav className="prompt-template-list prompt-fragment-list" aria-label={uiText('片段列表')}>
        <Button onClick={() => choose()}>{uiText('＋ 新建片段')}</Button>
        <Input
          aria-label={uiText('搜索提示词片段')}
          placeholder={uiText('搜索名称或正文')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {visible.map((fragment) => (
          <button
            key={fragment.id}
            className={
              selectedId === fragment.id
                ? 'prompt-browser-choice selected'
                : 'prompt-browser-choice'
            }
            onClick={() => choose(fragment)}
          >
            <strong>{fragment.name}</strong>
            {fragment.builtin && <span>{uiText('内置')}</span>}
          </button>
        ))}
      </nav>
      <div className="prompt-template-editor prompt-fragment-editor">
        <div className="prompt-template-heading">
          {selected ? (
            <h2>{selected.name}</h2>
          ) : (
            <Input
              className="prompt-fragment-name"
              aria-label={uiText('片段名称')}
              placeholder={uiText('为新片段命名')}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          )}
          {selected?.builtin && <span className="prompt-fragment-badge">{uiText('内置')}</span>}
        </div>
        <TemplateTextEditor
          aria-label={uiText('片段正文')}
          rows={18}
          spellCheck={false}
          value={draft.content}
          readOnly={selected?.builtin}
          editorContext={editorContext}
          onChange={(event) => setDraft({ ...draft, content: event.target.value })}
        />
        <div className="modal-actions">
          <Button
            primary
            disabled={!!selected?.builtin || !draft.name.trim() || !draft.content.trim()}
            onClick={save}
          >
            {uiText('保存片段')}
          </Button>
          {selected ? (
            <Button onClick={() => choose(selected, true)}>{uiText('复制片段')}</Button>
          ) : null}
          {selected && !selected.builtin ? (
            <Button onClick={remove}>{uiText('删除片段')}</Button>
          ) : null}
        </div>
      </div>
      <NoticeToast message={notice} />
      <NoticeToast message={error} />
    </section>
  );
}
