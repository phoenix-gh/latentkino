/** 提示词设置：按创作方案、模型适配与工具浏览固定模板，并管理用户创作方案。 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import type { PromptPairTemplate } from './catalog';
import type { TemplateState } from './overrides';
import { operationVariableKeys } from './operations';
import { buildTemplateEditorContext } from './placeholder-catalog';
import { renderTemplateTexts } from './template-runtime';
import { outputRequirements } from './output-requirements';
import { requiresStructuredOutput } from './output-requirements';
import { OutputRequirementsHelp } from './OutputRequirementsHelp';
import { TemplateFields } from './TemplateFields';
import { isImagePromptOperation } from '../../shared/asset-template';
import { PromptFragmentLibrary } from './PromptFragmentLibrary';
import type { PromptOperation } from './preset-types';
import './prompt-templates.css';

type Catalog = Awaited<ReturnType<typeof loadCatalog>>;
type CatalogItem = { path: string; label: string };
type CatalogGroup = { title: string; description?: string; items: CatalogItem[] };
type Category = 'schemes' | 'adapters' | 'tools' | 'fragments';
type ProductionFlow = 'storyboard' | 'continuous';
type SchemeDialog = 'create' | 'rename';

// 按工作台的创作步骤排列，未列出的新增环节保留在末尾。
const FLOW_OPERATION_ORDER: Record<ProductionFlow, readonly string[]> = {
  storyboard: ['script', 'assets', 'storyboard', 'storyboardImage', 'storyboardGrid'],
  continuous: [
    'continuous:idea',
    'continuous:plan',
    'continuous:image',
    'continuous:first',
    'continuous:continue',
  ],
};

async function loadCatalog() {
  return unwrap(window.studio.promptTemplates.catalog());
}

function catalogGroups(
  catalog: Catalog,
  category: Category,
  schemeId: string,
  flow: ProductionFlow,
): CatalogGroup[] {
  if (category === 'schemes') {
    const scheme = catalog.schemes.find((item) => item.id === schemeId);
    if (!scheme) return [];
    const order = FLOW_OPERATION_ORDER[flow];
    const operations = scheme.operations
      .filter((item) => item.family === flow)
      .sort((first, second) => {
        const firstIndex = order.indexOf(first.operation);
        const secondIndex = order.indexOf(second.operation);
        return (
          (firstIndex < 0 ? order.length : firstIndex) -
          (secondIndex < 0 ? order.length : secondIndex)
        );
      });
    return [
      { title: '创作环节', items: operations },
      { title: '素材', items: scheme.assets },
    ].filter((group) => group.items.length);
  }
  if (category === 'adapters')
    return catalog.adapters.map((adapter) => ({
      title: adapter.name,
      description: adapter.description,
      items: adapter.templates,
    }));
  return category === 'tools' ? [{ title: '工具模板', items: catalog.tools }] : [];
}

export function PromptTemplateBrowser({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [category, setCategory] = useState<Category>('schemes');
  const [fragmentDirty, setFragmentDirty] = useState(false);
  const [flow, setFlow] = useState<ProductionFlow>('storyboard');
  const [schemeId, setSchemeId] = useState('');
  const [selectedPath, setSelectedPath] = useState('');
  const [state, setState] = useState<TemplateState>();
  const [draft, setDraft] = useState<PromptPairTemplate>({ systemPrompt: '', taskPrompt: '' });
  const [pending, setPending] = useState(false);
  const [schemeDialog, setSchemeDialog] = useState<SchemeDialog>();
  const [schemeName, setSchemeName] = useState('');
  const [sourceSchemeId, setSourceSchemeId] = useState('');
  const [search, setSearch] = useState('');
  const requestId = useRef(0);
  const groups = useMemo(
    () => (catalog ? catalogGroups(catalog, category, schemeId, flow) : []),
    [catalog, category, schemeId, flow],
  );
  const selectedScheme = catalog?.schemes.find((item) => item.id === schemeId);
  const filteredGroups = groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        `${uiText(group.title)} ${uiText(item.label)}`
          .toLocaleLowerCase()
          .includes(search.trim().toLocaleLowerCase()),
      ),
    }))
    .filter((group) => group.items.length);
  const isCustomScheme = schemeId.startsWith('custom:scheme:');
  const dirty =
    category === 'fragments'
      ? fragmentDirty
      : !!state && JSON.stringify(state.current) !== JSON.stringify(draft);
  const operation = state?.operation ?? '';
  const editorContext = useMemo(
    () =>
      buildTemplateEditorContext(operation, {
        unavailableReason: '在设置中编辑时没有具体任务，可用示例值预览。',
      }),
    [operation],
  );

  useEffect(() => {
    let live = true;
    void loadCatalog()
      .then((loaded) => {
        if (!live) return;
        setCatalog(loaded);
        const firstScheme = loaded.schemes[0]?.id ?? '';
        setSchemeId(firstScheme);
        const first = catalogGroups(loaded, 'schemes', firstScheme, 'storyboard')[0]?.items[0]
          ?.path;
        if (first) void open(first);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
      requestId.current += 1;
    };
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
    const request = ++requestId.current;
    const loaded = await unwrap(window.studio.promptTemplates.get({ path }));
    if (request !== requestId.current) return false;
    setSelectedPath(path);
    setState(loaded);
    setDraft(loaded.current);
    return true;
  }

  async function canLeave() {
    return !dirty || (await confirmAction(uiText('当前模板有未保存修改，放弃并切换？')));
  }

  async function select(path: string) {
    if (path === selectedPath || pending || !(await canLeave())) return;
    await open(path).catch((error) => toast.error(error.message));
  }

  async function changeCategory(next: Category) {
    if (next === category || pending || !(await canLeave()) || !catalog) return;
    if (next === 'fragments') {
      setCategory(next);
      setSearch('');
      return;
    }
    const first = catalogGroups(catalog, next, schemeId, flow)[0]?.items[0]?.path;
    try {
      if (first) {
        if (!(await open(first))) return;
      } else {
        setSelectedPath('');
        setState(undefined);
      }
      setCategory(next);
      setSearch('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function changeScheme(next: string) {
    if (next === schemeId || pending || !(await canLeave()) || !catalog) return;
    const first = catalogGroups(catalog, 'schemes', next, flow)[0]?.items[0]?.path;
    try {
      if (first) {
        if (!(await open(first))) return;
      } else {
        setSelectedPath('');
        setState(undefined);
      }
      setSchemeId(next);
      setSearch('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function changeFlow(next: ProductionFlow) {
    if (next === flow || pending || !catalog) return;
    const nextGroups = catalogGroups(catalog, 'schemes', schemeId, next);
    const visible = nextGroups.some((group) =>
      group.items.some((item) => item.path === selectedPath),
    );
    if (!visible && !(await canLeave())) return;
    try {
      if (!visible) {
        const first = nextGroups[0]?.items[0]?.path;
        if (first && !(await open(first))) return;
      }
      setFlow(next);
      setSearch('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function run(task: () => Promise<TemplateState | undefined>, message: string) {
    setPending(true);
    try {
      const next = await task();
      if (!next) return;
      setState(next);
      setDraft(next.current);
      setCatalog(await loadCatalog());
      toast.success(
        next.outputRequirementsInserted
          ? uiText('已保存，并在任务提示词末尾自动插入输出格式占位符。')
          : message,
        { duration: 3500 },
      );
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
      uiText('已保存，之后的编写会使用修改后的模板。'),
    );
  }

  function reset() {
    if (!state) return;
    return run(async () => {
      if (!(await confirmAction(uiText('恢复默认将删除这份模板的修改，继续？')))) return;
      return unwrap(
        window.studio.promptTemplates.reset({ path: state.path, expectedRevision: state.revision }),
      );
    }, uiText('已恢复默认模板。'));
  }

  async function openSchemeDialog(mode: SchemeDialog) {
    if (pending || !(await canLeave())) return;
    if (dirty && state) setDraft(state.current);
    setSchemeName(mode === 'rename' ? (selectedScheme?.name ?? '') : '');
    setSourceSchemeId(schemeId);
    setSchemeDialog(mode);
  }

  async function saveScheme() {
    if (!schemeDialog || pending || !schemeName.trim() || !catalog) return;
    setPending(true);
    try {
      if (schemeDialog === 'create') {
        const created = await unwrap(
          window.studio.promptTemplates.createScheme({ name: schemeName, sourceSchemeId }),
        );
        const next = await loadCatalog();
        setCatalog(next);
        setSchemeId(created.id);
        setSchemeDialog(undefined);
        const first = catalogGroups(next, 'schemes', created.id, flow)[0]?.items[0]?.path;
        if (first) await open(first);
        toast.success(uiText('创作方案已创建。'));
      } else {
        const option = await unwrap(window.studio.promptTemplates.schemes());
        const current = option.find((item) => item.id === schemeId);
        if (!current?.revision) throw new Error(uiText('方案已不可用，请重新打开。'));
        await unwrap(
          window.studio.promptTemplates.renameScheme({
            schemeId,
            name: schemeName,
            expectedRevision: current.revision,
          }),
        );
        setCatalog(await loadCatalog());
        setSchemeDialog(undefined);
        toast.success(uiText('方案名称已更新。'));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  async function deleteScheme() {
    if (!isCustomScheme || pending || !(await canLeave())) return;
    if (dirty && state) setDraft(state.current);
    if (
      !(await confirmAction(
        uiText('删除创作方案「{0}」及其模板修改？此操作无法撤销。', selectedScheme?.name ?? ''),
      ))
    )
      return;
    setPending(true);
    try {
      const option = await unwrap(window.studio.promptTemplates.schemes());
      const current = option.find((item) => item.id === schemeId);
      if (!current?.revision) throw new Error(uiText('方案已不可用，请重新打开。'));
      await unwrap(
        window.studio.promptTemplates.removeScheme({
          schemeId,
          expectedRevision: current.revision,
        }),
      );
      const next = await loadCatalog();
      const firstScheme = next.schemes[0]?.id ?? '';
      setCatalog(next);
      setSchemeId(firstScheme);
      const first = catalogGroups(next, 'schemes', firstScheme, flow)[0]?.items[0]?.path;
      if (first) await open(first);
      toast.success(uiText('创作方案已删除。'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="prompt-library">
      <div className="prompt-library-toolbar">
        <div className="prompt-library-categories" role="tablist" aria-label={uiText('模板类别')}>
          {(
            [
              ['schemes', uiText('创作方案')],
              ['adapters', uiText('模型适配')],
              ['tools', uiText('工具')],
              ['fragments', uiText('提示词片段')],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={category === key}
              disabled={pending}
              onClick={() => void changeCategory(key)}
            >
              {uiText(label)}
            </button>
          ))}
        </div>
        {category === 'schemes' && (
          <div className="prompt-scheme-bar">
            <label className="prompt-scheme-select">
              <span>{uiText('创作方案')}</span>
              <NativeSelect
                aria-label={uiText('创作方案')}
                value={schemeId}
                disabled={pending || !catalog}
                onChange={(event) => void changeScheme(event.target.value)}
              >
                {catalog?.schemes.map((scheme) => (
                  <option key={scheme.id} value={scheme.id}>
                    {scheme.id.startsWith('custom:scheme:') ? scheme.name : uiText(scheme.name)}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <div className="prompt-scheme-actions">
              {isCustomScheme && (
                <Button
                  small
                  aria-label={uiText('重命名方案')}
                  title={uiText('重命名方案')}
                  disabled={pending}
                  onClick={() => void openSchemeDialog('rename')}
                >
                  <Pencil size={15} />
                </Button>
              )}
              {isCustomScheme && (
                <Button
                  small
                  aria-label={uiText('删除方案')}
                  title={uiText('删除方案')}
                  disabled={pending}
                  onClick={() => void deleteScheme()}
                >
                  <Trash2 size={15} />
                </Button>
              )}
              <Button
                small
                disabled={pending || !catalog?.schemes.length}
                onClick={() => void openSchemeDialog('create')}
              >
                <Plus size={15} />
                {uiText('新建方案')}
              </Button>
            </div>
          </div>
        )}
      </div>
      {category === 'fragments' ? (
        <PromptFragmentLibrary onDirtyChange={setFragmentDirty} />
      ) : (
        <div className="prompt-template-browser">
          <nav className="prompt-template-list" aria-label={uiText('提示词模板列表')}>
            {category === 'schemes' && (
              <div className="prompt-flow-switch" role="group" aria-label={uiText('制作流程')}>
                <button
                  type="button"
                  aria-pressed={flow === 'storyboard'}
                  disabled={pending}
                  onClick={() => void changeFlow('storyboard')}
                >
                  {uiText('多分镜制作')}
                </button>
                <button
                  type="button"
                  aria-pressed={flow === 'continuous'}
                  disabled={pending}
                  onClick={() => void changeFlow('continuous')}
                >
                  {uiText('持续镜头制作')}
                </button>
              </div>
            )}
            <Input
              aria-label={uiText('搜索模板')}
              placeholder={uiText('搜索模板')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {filteredGroups.map((group) => (
              <section key={group.title}>
                <h3 title={group.description && uiText(group.description)}>
                  {uiText(group.title)}
                </h3>
                {group.items.map((item) => {
                  const status = catalog?.status[item.path];
                  return (
                    <button
                      type="button"
                      key={item.path}
                      disabled={pending}
                      className={item.path === selectedPath ? 'is-selected' : ''}
                      aria-current={item.path === selectedPath}
                      onClick={() => void select(item.path)}
                    >
                      <span>{uiText(item.label)}</span>
                      {status && (
                        <span
                          className={`prompt-template-mark${status.builtinChanged ? ' is-warning' : ''}`}
                          title={
                            status.builtinChanged
                              ? uiText('已修改，默认内容之后有更新')
                              : uiText('已修改')
                          }
                        >
                          {uiText('已修改')}
                        </span>
                      )}
                    </button>
                  );
                })}
              </section>
            ))}
            {!filteredGroups.length && (
              <p className="prompt-template-empty">{uiText('没有匹配的模板')}</p>
            )}
          </nav>
          {state ? (
            <section
              className="prompt-template-editor"
              aria-label={uiText('编辑模板：{0}', uiText(state.name))}
            >
              <div
                className="prompt-template-heading"
                title={uiText('保存后，所有使用这份模板的地方都会生效。')}
              >
                <div className="prompt-template-title">
                  <h2>{uiText(state.name)}</h2>
                  <p className="muted">
                    {category === 'schemes'
                      ? isCustomScheme
                        ? selectedScheme?.name
                        : uiText(selectedScheme?.name ?? '')
                      : category === 'adapters'
                        ? uiText('模型适配')
                        : uiText('工具')}
                  </p>
                </div>
                <div className="prompt-template-badges">
                  {requiresStructuredOutput(operation) && (
                    <OutputRequirementsHelp
                      requirements={outputRequirements(operation as PromptOperation)}
                    />
                  )}
                  <Badge variant="secondary">
                    {isCustomScheme && category === 'schemes' ? uiText('用户方案') : uiText('内置')}
                  </Badge>
                  <Badge variant={state.customized ? 'warning' : 'secondary'}>
                    {state.customized ? uiText('已修改') : uiText('默认')}
                  </Badge>
                </div>
              </div>
              {state.builtinChanged && (
                <p className="prompt-template-note is-warning">
                  {uiText('默认模板已有更新，恢复默认将丢弃当前修改。')}
                </p>
              )}
              <TemplateFields
                value={draft}
                onChange={setDraft}
                readOnly={pending}
                single={isImagePromptOperation(operation)}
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
                    {uiText('恢复默认')}
                  </Button>
                )}
                <Button primary disabled={pending || !dirty} onClick={() => void save()}>
                  {uiText('保存')}
                </Button>
              </div>
            </section>
          ) : (
            <p className="muted">{uiText('正在读取模板…')}</p>
          )}
        </div>
      )}
      {schemeDialog && (
        <Modal
          title={schemeDialog === 'create' ? uiText('新建创作方案') : uiText('重命名创作方案')}
          onClose={() => {
            if (!pending) setSchemeDialog(undefined);
          }}
        >
          <form
            className="prompt-scheme-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveScheme();
            }}
          >
            <Field label={uiText('方案名称')}>
              <Input
                aria-label={uiText('方案名称')}
                value={schemeName}
                maxLength={80}
                disabled={pending}
                onChange={(event) => setSchemeName(event.target.value)}
              />
            </Field>
            {schemeDialog === 'create' && (
              <Field label={uiText('复制自')}>
                <NativeSelect
                  aria-label={uiText('复制自')}
                  value={sourceSchemeId}
                  disabled={pending}
                  onChange={(event) => setSourceSchemeId(event.target.value)}
                >
                  {catalog?.schemes.map((scheme) => (
                    <option key={scheme.id} value={scheme.id}>
                      {scheme.id.startsWith('custom:scheme:') ? scheme.name : uiText(scheme.name)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {schemeDialog === 'create' && (
              <p className="muted">{uiText('复制来源方案当前生效的模板，创建后可独立修改。')}</p>
            )}
            <div className="modal-actions">
              <Button disabled={pending} onClick={() => setSchemeDialog(undefined)}>
                {uiText('取消')}
              </Button>
              <Button
                primary
                disabled={pending || !schemeName.trim()}
                loading={pending}
                onClick={() => void saveScheme()}
              >
                {schemeDialog === 'create' ? uiText('创建方案') : uiText('保存名称')}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
