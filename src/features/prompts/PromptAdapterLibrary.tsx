/**
 * 模型适配库：查看内置适配器，复制为自己的适配器并按生成类型编辑改写模板。
 * 每次保存产生新版本，已用于生成的版本保持不变。
 */
import React, { useEffect, useState } from 'react';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Field, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Badge } from '../../components/ui/badge';
import type { Mode } from '../../shared/domain';
import type {
  PromptAdapterListItem,
  PromptAdapterVersion,
  PromptPairText,
} from '../../shared/prompt-adapter';
import { TemplateFields } from './TemplateFields';
import { buildTemplateEditorContext } from './placeholder-catalog';
import { ADAPTER_REWRITE_OPERATION_KEY } from './operations/registry';

interface AdapterDraft {
  name: string;
  description: string;
  rewrites: PromptAdapterVersion['rewrites'];
}

const EMPTY_PAIR: PromptPairText = { systemPrompt: '', taskPrompt: '' };

function draftOf(adapter?: PromptAdapterListItem): AdapterDraft {
  const latest = adapter?.versions.at(-1);
  return {
    name: adapter?.name ?? '',
    description: adapter?.description ?? '',
    rewrites: structuredClone(latest?.rewrites ?? {}),
  };
}

export function PromptAdapterLibrary({
  onDirtyChange,
}: {
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [adapters, setAdapters] = useState<PromptAdapterListItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [selectedMode, setSelectedMode] = useState<Mode>('T2VA');
  const [draft, setDraft] = useState<AdapterDraft>(draftOf());
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const selected = adapters.find((adapter) => adapter.id === selectedId);
  const readOnly = !selected || selected.builtin;
  const dirty = !readOnly && JSON.stringify(draft) !== JSON.stringify(draftOf(selected));
  const modes = selected?.modes ?? [];
  const mode = modes.includes(selectedMode) ? selectedMode : modes[0];
  const rewriteContext = buildTemplateEditorContext(ADAPTER_REWRITE_OPERATION_KEY, {
    generationMode: mode,
  });

  useEffect(() => {
    void reload();
  }, []);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  async function reload(nextSelectedId?: string) {
    try {
      const rows = await unwrap(window.studio.promptAdapters.list());
      setAdapters(rows);
      const target = rows.find((adapter) => adapter.id === nextSelectedId) ?? rows[0];
      setSelectedId(target?.id ?? '');
      setDraft(draftOf(target));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function choose(adapter: PromptAdapterListItem) {
    if (dirty && !(await confirmAction('适配器有未保存修改，放弃并切换？'))) return;
    setSelectedId(adapter.id);
    setDraft(draftOf(adapter));
    setError('');
  }

  async function copySelected() {
    if (!selected) return;
    if (dirty && !(await confirmAction('适配器有未保存修改，放弃并复制？'))) return;
    await runAction('已复制为新的适配器，可以开始编辑。', async () => {
      const created = await unwrap(
        window.studio.promptAdapters.create({
          sourceVersionId: selected.versions.at(-1)!.id,
          name: `${selected.name}（副本）`,
        }),
      );
      await reload(created.id);
    });
  }

  async function saveSelected() {
    if (!selected) return;
    await runAction('已保存为新版本；之前生成时使用的版本保持不变。', async () => {
      const saved = await unwrap(
        window.studio.promptAdapters.saveVersion({
          adapterId: selected.id,
          expectedRevision: selected.revision,
          ...draft,
        }),
      );
      await reload(saved.id);
    });
  }

  async function archiveSelected() {
    if (!selected) return;
    if (!(await confirmAction(`归档适配器「${selected.name}」？已使用的版本仍可查看。`))) return;
    await runAction('适配器已归档。', async () => {
      await unwrap(
        window.studio.promptAdapters.archive({
          adapterId: selected.id,
          expectedRevision: selected.revision,
        }),
      );
      await reload();
    });
  }

  async function runAction(successMessage: string, action: () => Promise<void>) {
    setNotice('');
    setError('');
    try {
      await action();
      setNotice(successMessage);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function updateRewrite(pair: PromptPairText) {
    if (!mode) return;
    setDraft({ ...draft, rewrites: { ...draft.rewrites, [mode]: pair } });
  }

  return (
    <section className="panel prompt-adapter-library">
      <div className="section-heading">
        <div>
          <h2>模型适配</h2>
          <p className="muted">
            改写模板把段落的中文描述写成目标模型可直接使用的最终提示词，按生成类型分别填写。
          </p>
        </div>
      </div>
      <div className="prompt-fragment-layout">
        <div>
          {adapters.map((adapter) => (
            <button
              key={adapter.id}
              className={
                selectedId === adapter.id
                  ? 'prompt-browser-choice selected'
                  : 'prompt-browser-choice'
              }
              onClick={() => choose(adapter)}
            >
              <strong>{adapter.name}</strong>
              <span>
                {adapter.outputType === 'video' ? '视频' : '图片'} ·{' '}
                {adapter.builtin ? '内置' : `自定义 · v${adapter.versions.at(-1)?.version}`}
              </span>
            </button>
          ))}
        </div>
        {selected && mode ? (
          <div>
            <div className="row">
              <Badge variant="secondary">{selected.builtin ? '内置只读' : '自定义'}</Badge>
              {readOnly && <span className="muted">复制后可编辑。</span>}
            </div>
            <Field label="适配器名称">
              <input
                value={draft.name}
                disabled={readOnly}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <Field label="说明">
              <input
                value={draft.description}
                disabled={readOnly}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </Field>
            <div className="segmented adapter-mode-tabs" role="tablist" aria-label="生成类型">
              {modes.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={mode === key}
                  className={mode === key ? 'active' : ''}
                  onClick={() => setSelectedMode(key)}
                >
                  {key}
                </button>
              ))}
            </div>
            <TemplateFields
              value={draft.rewrites[mode] ?? EMPTY_PAIR}
              onChange={updateRewrite}
              variables={rewriteContext.allowedVariables}
              editorContext={rewriteContext}
              readOnly={readOnly}
            />
            <div className="row">
              {readOnly ? null : (
                <Button primary disabled={!dirty} onClick={saveSelected}>
                  保存新版本
                </Button>
              )}
              <Button onClick={copySelected}>复制为新适配器</Button>
              {readOnly ? null : <Button onClick={archiveSelected}>归档</Button>}
            </div>
          </div>
        ) : (
          <p className="muted">请选择一个适配器。</p>
        )}
      </div>
      <NoticeToast message={notice} />
      <NoticeToast message={error} />
    </section>
  );
}
