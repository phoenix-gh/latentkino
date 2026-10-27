import { confirmAction } from '../../renderer/dialogs';
import React, { useEffect, useState } from 'react';
import { Button, Field, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { TemplateTextEditor } from './TemplateTextEditor';
import { buildFragmentEditorContext } from './placeholder-catalog';
import { NativeSelect } from '../../components/ui/native-select';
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
  const [exampleOperation, setExampleOperation] = useState('script');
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
    [fragment.name, fragment.description, fragment.content, ...fragment.tags]
      .join('\n')
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase()),
  );
  const editorContext = buildFragmentEditorContext(exampleOperation);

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
    if (dirty && !(await confirmAction('片段有未保存修改，放弃并切换？'))) return;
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
      setNotice('提示词片段已保存。');
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function remove() {
    if (
      !selected ||
      !(await confirmAction(`删除片段「${selected.name}」？已经插入的文字保持原样。`))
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
      setNotice('片段已删除。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  return (
    <section className="panel prompt-fragment-library">
      <div className="section-heading">
        <div>
          <h2>提示词片段</h2>
          <p className="muted">片段插入为可编辑文字副本，后续修改或删除不影响已经插入的内容。</p>
        </div>
        <Button onClick={() => choose()}>新建片段</Button>
      </div>
      <div className="prompt-fragment-layout">
        <div>
          <input
            aria-label="搜索提示词片段"
            placeholder="搜索名称、标签或说明"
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
              <span>
                {fragment.builtin ? '内置 · ' : ''}
                {fragment.tags.join(' · ')}
              </span>
            </button>
          ))}
        </div>
        <div>
          <Field label="片段名称">
            <input
              value={draft.name}
              disabled={selected?.builtin}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </Field>
          <Field label="标签（逗号分隔）">
            <input
              value={draft.tags}
              disabled={selected?.builtin}
              onChange={(event) => setDraft({ ...draft, tags: event.target.value })}
            />
          </Field>
          <Field label="片段说明">
            <input
              value={draft.description}
              disabled={selected?.builtin}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </Field>
          <Field label="占位符示例场景">
            <NativeSelect
              value={exampleOperation}
              onChange={(event) => setExampleOperation(event.target.value)}
            >
              <option value="script">普通视频 · 故事脚本</option>
              <option value="continuous:continue">持续镜头 · 续接任务</option>
              {['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'].map((mode) => (
                <option key={mode} value={`h3:${mode}`}>
                  H3 · {mode}
                </option>
              ))}
              {[
                ['character', '角色'],
                ['scene', '场景'],
                ['prop', '道具'],
              ].map(([type, label]) => (
                <option key={type} value={`asset:${type}:design`}>
                  资产 · {label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="片段正文">
            <TemplateTextEditor
              aria-label="片段正文"
              rows={8}
              value={draft.content}
              readOnly={selected?.builtin}
              editorContext={editorContext}
              onChange={(event) => setDraft({ ...draft, content: event.target.value })}
            />
          </Field>
          <div className="row">
            <Button
              primary
              disabled={!!selected?.builtin || !draft.name.trim() || !draft.content.trim()}
              onClick={save}
            >
              保存片段
            </Button>
            {selected ? <Button onClick={() => choose(selected, true)}>复制片段</Button> : null}
            {selected && !selected.builtin ? <Button onClick={remove}>删除片段</Button> : null}
          </div>
        </div>
      </div>
      <NoticeToast message={notice} />
      <NoticeToast message={error} />
    </section>
  );
}
