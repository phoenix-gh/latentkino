/**
 * 提示词模板浏览与编辑（ADR-0003）：列出全部内置模板，每份只有“默认 / 已修改”两种状态。
 * 保存即覆盖默认值并对所有使用它的地方生效；重置即删除修改，恢复内置内容。
 */
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { Button, unwrap } from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import type { PromptPairTemplate } from './catalog';
import type { TemplateState } from './overrides';
import { operationVariableKeys } from './operations';
import { buildTemplateEditorContext } from './placeholder-catalog';
import { renderTemplateTexts } from './template-runtime';
import { outputRequirements } from './output-requirements';
import { OutputRequirementsHelp } from './OutputRequirementsHelp';
import { TemplateFields } from './TemplateFields';
import type { PromptOperation } from './preset-types';
import './prompt-templates.css';

type Catalog = Awaited<ReturnType<typeof loadCatalog>>;
type CatalogItem = { path: string; label: string };
type CatalogGroup = { title: string; description?: string; items: CatalogItem[] };

async function loadCatalog() {
  return unwrap(window.studio.promptTemplates.catalog());
}

/** 按“方案 · 创作环节 / 方案 · 素材 / 模型写法 / 工具”分组，顺序与制作流程一致。 */
function catalogGroups(catalog: Catalog): CatalogGroup[] {
  return [
    ...catalog.schemes.flatMap((scheme) => [
      {
        title: `${scheme.name} · 创作环节`,
        description: scheme.description,
        items: scheme.operations,
      },
      { title: `${scheme.name} · 素材`, items: scheme.assets },
    ]),
    ...catalog.adapters.map((adapter) => ({
      title: `模型写法 · ${adapter.name}`,
      description: adapter.description,
      items: adapter.templates,
    })),
    { title: '工具', items: catalog.tools },
  ];
}

export function PromptTemplateBrowser({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [selectedPath, setSelectedPath] = useState('');
  const [state, setState] = useState<TemplateState>();
  const [draft, setDraft] = useState<PromptPairTemplate>({ systemPrompt: '', taskPrompt: '' });
  const [pending, setPending] = useState(false);
  const groups = useMemo(() => (catalog ? catalogGroups(catalog) : []), [catalog]);
  const dirty = !!state && JSON.stringify(state.current) !== JSON.stringify(draft);
  const operation = state?.operation ?? '';
  const editorContext = useMemo(
    () =>
      buildTemplateEditorContext(operation, {
        unavailableReason: '在设置中编辑时没有具体任务，可用示例值预览。',
      }),
    [operation],
  );

  useEffect(() => {
    void loadCatalog()
      .then((loaded) => {
        setCatalog(loaded);
        const first = catalogGroups(loaded)[0]?.items[0]?.path;
        if (first) void open(first);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
  }, []);

  useEffect(() => {
    onDirtyChange(dirty);
    const unregister = registerUnsavedChanges(() => dirty);
    return () => {
      onDirtyChange(false);
      unregister();
    };
  }, [dirty]);

  async function open(path: string) {
    const loaded = await unwrap(window.studio.promptTemplates.get({ path }));
    setSelectedPath(path);
    setState(loaded);
    setDraft(loaded.current);
  }

  async function select(path: string) {
    if (path === selectedPath) return;
    if (dirty && !(await confirmAction('当前模板有未保存修改，放弃并切换？'))) return;
    await open(path).catch((error) => toast.error(error.message));
  }

  async function run(task: () => Promise<TemplateState | undefined>, message: string) {
    setPending(true);
    try {
      const next = await task();
      if (!next) return;
      setState(next);
      setDraft(next.current);
      setCatalog(await loadCatalog());
      toast.success(message, { duration: 3500 });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  function save() {
    if (!state) return;
    return run(
      () =>
        unwrap(
          window.studio.promptTemplates.save({
            path: state.path,
            ...draft,
            expectedRevision: state.revision,
          }),
        ),
      '已保存，之后的编写都会使用修改后的模板。',
    );
  }

  function reset() {
    if (!state) return;
    return run(async () => {
      if (!(await confirmAction('重置将删除你的修改，恢复为默认提示词。继续？'))) return;
      return unwrap(
        window.studio.promptTemplates.reset({ path: state.path, expectedRevision: state.revision }),
      );
    }, '已重置为默认提示词。');
  }

  function statusOf(path: string) {
    return catalog?.status[path];
  }

  return (
    <div className="prompt-template-browser">
      <nav className="prompt-template-list" aria-label="提示词模板列表">
        {groups.map((group) => (
          <section key={group.title}>
            <h3 title={group.description}>{group.title}</h3>
            {group.items.map((item) => {
              const status = statusOf(item.path);
              return (
                <button
                  type="button"
                  key={item.path}
                  className={item.path === selectedPath ? 'is-selected' : ''}
                  aria-current={item.path === selectedPath}
                  onClick={() => void select(item.path)}
                >
                  <span>{item.label}</span>
                  {status && (
                    <span
                      className={`prompt-template-mark${status.builtinChanged ? ' is-warning' : ''}`}
                      title={status.builtinChanged ? '已修改，内置提示词之后有更新' : '已修改'}
                    >
                      已修改
                    </span>
                  )}
                </button>
              );
            })}
          </section>
        ))}
      </nav>
      {state ? (
        <section className="prompt-template-editor" aria-label={`编辑模板：${state.name}`}>
          <div className="prompt-template-heading">
            <div>
              <h2>{state.name}</h2>
              <p className="muted">
                <code>src/prompts/builtin/{state.path}</code>
              </p>
            </div>
            <Badge variant={state.customized ? 'warning' : 'secondary'}>
              {state.customized ? '已修改' : '默认'}
            </Badge>
          </div>
          <p className={`prompt-template-note${state.builtinChanged ? ' is-warning' : ''}`}>
            {state.builtinChanged
              ? '内置提示词在你修改之后有更新。重置可改用最新的默认内容（会丢弃你的修改）。'
              : state.customized
                ? '正在使用你的修改，所有使用这份模板的地方都会生效。'
                : '正在使用内置默认内容。修改并保存后对所有使用这份模板的地方生效。'}
          </p>
          {outputRequirements(operation as PromptOperation) && (
            <OutputRequirementsHelp
              requirements={outputRequirements(operation as PromptOperation)}
            />
          )}
          <TemplateFields
            value={draft}
            onChange={setDraft}
            variables={operationVariableKeys(operation)}
            editorContext={editorContext}
            previewProvider={async () => {
              const [system, task] = renderTemplateTexts(
                [draft.systemPrompt, draft.taskPrompt],
                { ...editorContext.exampleValues },
                { allowedVariables: editorContext.allowedVariables },
              );
              return { system, task };
            }}
          />
          <div className="modal-actions">
            {state.customized && (
              <Button disabled={pending} onClick={() => void reset()}>
                重置
              </Button>
            )}
            <Button primary disabled={pending || !dirty} onClick={() => void save()}>
              保存
            </Button>
          </div>
        </section>
      ) : (
        <p className="muted">正在读取模板…</p>
      )}
    </div>
  );
}
