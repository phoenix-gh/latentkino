import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Modal, unwrap } from '../../renderer/ui';
import {
  buildTemplateEditorContext,
  previewValue,
  promptOperationLabel,
} from './placeholder-catalog';
import { renderTemplateTexts, templateVariables } from './template-runtime';
import type {
  PromptFragment,
  TemplateEditorContext,
  TemplateEditorPreview,
  TemplatePreviewProvider,
} from './editor-types';
import './prompt-tools.css';

export function PromptInsertBrowser({
  context,
  template,
  initialTab = 'placeholders',
  initialKey,
  previewProvider,
  onInsert,
  onClose,
}: {
  context: TemplateEditorContext;
  template: string;
  initialTab?: 'placeholders' | 'fragments';
  initialKey?: string;
  previewProvider?: TemplatePreviewProvider;
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState(initialKey ?? context.allowedVariables[0] ?? '');
  const [fragments, setFragments] = useState<PromptFragment[]>([]);
  const [fragmentId, setFragmentId] = useState('');
  const [mode, setMode] = useState<'example' | 'current'>('example');
  const [preview, setPreview] = useState<TemplateEditorPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const descriptors =
    preview?.descriptors ??
    context.descriptors ??
    buildTemplateEditorContext(context.operation, context).descriptors ??
    [];
  const selected = descriptors.find((descriptor) => descriptor.key === selectedKey);
  const fragment = fragments.find((item) => item.id === fragmentId);
  const query = search.trim().toLocaleLowerCase();
  const visibleDescriptors = descriptors.filter((item) =>
    [uiText(item.label), item.key, uiText(item.description)]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query),
  );
  const visibleFragments = fragments.filter((item) =>
    [item.name, item.description, item.content, ...item.tags]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query),
  );
  const unknownVariables = fragment
    ? templateVariables(fragment.content).filter((key) => !context.allowedVariables.includes(key))
    : [];
  const insertion = tab === 'placeholders' && selected ? `{{${selected.key}}}` : fragment?.content;

  useEffect(() => {
    let live = true;
    void unwrap(window.studio.promptFragments.list())
      .then((items) => {
        if (!live) return;
        setFragments(items);
        setFragmentId(items[0]?.id ?? '');
      })
      .catch((failure: Error) => {
        if (live) setError(failure.message);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const requestGeneration = ++generation.current;
    setPending(true);
    setPreview(undefined);
    const request = async (): Promise<TemplateEditorPreview> => {
      if (previewProvider) return previewProvider({ mode, template });
      const values = mode === 'example' ? context.exampleValues : context.currentValues;
      if (!values)
        return {
          unavailableReason: context.unavailableReason ?? uiText('此入口没有真实当前上下文。'),
        };
      return {
        text: renderTemplateTexts([template], values, {
          allowedVariables: context.allowedVariables,
        })[0],
      };
    };
    void request()
      .then((result) => {
        if (generation.current === requestGeneration) setPreview(result);
      })
      .catch((failure: Error) => {
        if (generation.current === requestGeneration) setPreview({ errors: [failure.message] });
      })
      .finally(() => {
        if (generation.current === requestGeneration) setPending(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [context, template, mode, previewProvider]);

  return (
    <Modal title={uiText('插入占位符或提示词片段')} wide onClose={onClose}>
      <div className="prompt-insert-browser">
        <div className="prompt-browser-tabs" role="tablist" aria-label={uiText('插入内容类型')}>
          <Button
            role="tab"
            aria-selected={tab === 'placeholders'}
            primary={tab === 'placeholders'}
            onClick={() => {
              setTab('placeholders');
              setSearch('');
            }}
          >
            {uiText('占位符')}
          </Button>
          <Button
            role="tab"
            aria-selected={tab === 'fragments'}
            primary={tab === 'fragments'}
            onClick={() => {
              setTab('fragments');
              setSearch('');
            }}
          >
            {uiText('提示词片段')}
          </Button>
        </div>
        <div className="prompt-browser-grid">
          <div className="prompt-browser-list">
            <input
              className="prompt-browser-search"
              aria-label={uiText('搜索插入内容')}
              placeholder={uiText('搜索名称、标记或说明')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <div className="prompt-browser-results">
              {tab === 'placeholders'
                ? visibleDescriptors.map((item) => (
                    <button
                      type="button"
                      className={
                        item.key === selectedKey
                          ? 'prompt-browser-choice selected'
                          : 'prompt-browser-choice'
                      }
                      key={item.key}
                      onClick={() => setSelectedKey(item.key)}
                    >
                      <strong>{uiText(item.label)}</strong>
                      <code>{`{{${item.key}}}`}</code>
                    </button>
                  ))
                : visibleFragments.map((item) => (
                    <button
                      type="button"
                      className={
                        item.id === fragmentId
                          ? 'prompt-browser-choice selected'
                          : 'prompt-browser-choice'
                      }
                      key={item.id}
                      onClick={() => setFragmentId(item.id)}
                    >
                      <strong>{item.name}</strong>
                      <span>{item.tags.join(' · ')}</span>
                    </button>
                  ))}
            </div>
          </div>
          <div className="prompt-browser-detail">
            {tab === 'placeholders' && selected ? (
              <>
                <h3>
                  {uiText(selected.label)} <code>{`{{${selected.key}}}`}</code>
                </h3>
                <p>{uiText(selected.description)}</p>
                <dl className="prompt-descriptor">
                  <dt>{uiText('来源')}</dt>
                  <dd>{uiText(selected.source)}</dd>
                  <dt>{uiText('格式')}</dt>
                  <dd>{uiText(selected.format)}</dd>
                  <dt>{uiText('适用范围')}</dt>
                  <dd>
                    {selected.variants
                      ?.map((variant) => {
                        const [field, value] = variant.split('：');
                        return value
                          ? uiText('{0}：{1}', uiText(field), uiText(value))
                          : uiText(field);
                      })
                      .join(' · ') ?? uiText(promptOperationLabel(context.operation))}
                  </dd>
                  <dt>{uiText('缺失行为')}</dt>
                  <dd>{uiText(selected.missingBehavior)}</dd>
                </dl>
                <h4>{uiText('示例值（示例）')}</h4>
                <pre className="prompt-value-preview">
                  {(selected.exampleUnavailableReason &&
                    uiText(selected.exampleUnavailableReason)) ??
                    (selected.exampleValue || uiText('（空文字）'))}
                </pre>
                <h4>
                  {selected.availability === 'available'
                    ? uiText('当前值（真实上下文）')
                    : uiText('当前值不可用')}
                </h4>
                <pre className="prompt-value-preview">
                  {selected.availability === 'available'
                    ? selected.currentValue || uiText('（空文字）')
                    : uiText(selected.reason ?? context.unavailableReason ?? '')}
                </pre>
              </>
            ) : fragment ? (
              <>
                <h3>
                  {fragment.name}{' '}
                  {fragment.builtin ? <span className="badge">{uiText('内置')}</span> : null}
                </h3>
                <p>
                  {fragment.description ||
                    uiText('插入文字副本；后续修改片段不会改变已插入的正文。')}
                </p>
                <pre className="prompt-value-preview">{fragment.content}</pre>
                <p className={unknownVariables.length ? 'prompt-compatibility-error' : 'muted'}>
                  {unknownVariables.length
                    ? uiText(
                        '当前环节不支持：{0}。插入后需要调整，执行前会校验。',
                        [...new Set(unknownVariables)].map((key) => `{{${key}}}`).join('、'),
                      )
                    : uiText('此片段的占位符与当前环节兼容。')}
                </p>
              </>
            ) : (
              <p className="muted">{uiText('选择左侧内容查看详情。')}</p>
            )}
            <details className="prompt-full-preview">
              <summary>{uiText('完整模板预览')}</summary>
              <NativeSelect
                aria-label={uiText('完整模板预览内容')}
                value={mode}
                onChange={(event) => setMode(event.target.value as typeof mode)}
              >
                <option value="example">{uiText('示例值（示例）')}</option>
                <option value="current">{uiText('当前值（真实上下文）')}</option>
              </NativeSelect>
              <pre className="prompt-value-preview">
                {pending
                  ? uiText('正在展开…')
                  : ((preview?.unavailableReason && uiText(preview.unavailableReason)) ??
                    (preview?.errors?.length
                      ? preview.errors.join('\n')
                      : previewValue(
                          preview?.text ??
                            [preview?.system, preview?.task]
                              .filter((value) => value !== undefined)
                              .join('\n\n'),
                        )))}
              </pre>
            </details>
          </div>
        </div>
        {error ? <p role="alert">{error}</p> : null}
        <div className="modal-actions">
          <Button onClick={onClose}>{uiText('取消')}</Button>
          <Button
            primary
            disabled={insertion === undefined}
            onClick={() => {
              if (insertion !== undefined) onInsert(insertion);
            }}
          >
            {uiText('插入所选内容')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
