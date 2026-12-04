/**
 * 工作流编辑弹窗：四个分页共享一份草稿，导入、模型识别和参数绑定的结果随工作流一起保存。
 */
import { uiText } from '../../renderer/i18n/text';
import React, { useMemo, useRef, useState } from 'react';
import {
  Boxes,
  Download,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Textarea } from '../../components/ui/textarea';
import type { ApiWorkflow, ListBinding, Mapping, Settings, Workflow } from '../../shared/domain';
import { availableModelChoices } from '../../shared/model-selection';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../renderer/ui';
import { mergeSuggestedBindings } from './binding-merge';
import { bindingGaps } from './binding-rules';
import { detectListBindings, listBindingTargets } from './list-bindings';
import { detectOutputNodes, parseApiWorkflow } from './template-nodes';
import { pairedTemplateMatches, readWorkflowFile, type CanvasWorkflow } from './canvas-workflow';
import { convertCanvas, type NodeDefinitions } from './canvas-conversion';
import { WorkflowGraph } from './editor/WorkflowGraph';
import { CapabilitySection, OutputNodeSection } from './editor/CapabilitySection';
import { ListBindingSection } from './editor/ListBindingSection';
import { ParameterBindingSection } from './editor/ParameterBindingSection';
import { ExposedParamsSection } from './editor/ExposedParamsSection';
import { ModelDependencySection } from './editor/ModelDependencySection';
import {
  applyDependencyEdits,
  dependencyEdits,
  detectModelDependencies,
} from './model-dependencies';
import { parsePortableWorkflow, type PortableWorkflowDraft } from './portable-workflow';
import './editor/workflow-editor.css';

type WorkflowDraft = Omit<Workflow, 'id' | 'revision' | 'createdAt' | 'updatedAt'> &
  Partial<Pick<Workflow, 'id' | 'revision'>>;

type BindingAnalysis = { modelName: string; warnings: string[]; notes: string[] };

const editorSections = [
  { id: 'general', label: '常规设置', icon: Settings2 },
  { id: 'workflow', label: '工作流', icon: WorkflowIcon },
  { id: 'models', label: '依赖模型', icon: Boxes },
  { id: 'parameters', label: '参数设置', icon: SlidersHorizontal },
] as const;

type EditorSection = (typeof editorSections)[number]['id'];

const validationSections: Partial<Record<string, EditorSection>> = {
  INVALID_NAME: 'general',
  SERVICE_REMOVED: 'general',
  INVALID_DURATION: 'general',
  INVALID_SPEC: 'general',
  REFERENCE_LIMIT: 'general',
  ADAPTER_NOT_FOUND: 'general',
  INVALID_WORKFLOW: 'workflow',
  INVALID_WORKFLOW_ID: 'workflow',
  INVALID_OUTPUT: 'workflow',
  INVALID_MAPPING: 'parameters',
};

function newWorkflowDraft(): WorkflowDraft {
  return {
    name: '',
    serviceId: undefined,
    outputType: 'video',
    modes: ['I2VA'],
    template: {},
    mappings: [],
    listBindings: [],
    outputNodes: [],
    maxSeconds: 10,
    minSeconds: 1,
    durationOptions: [],
    maxReferences: 4,
    continuation: false,
    widthMultiple: 8,
    heightMultiple: 8,
    enabled: true,
  };
}

/** 启用列表绑定后，单值绑定不能再指向被列表接管的槽位和加载节点。 */
function withoutListTargets(template: ApiWorkflow, mappings: Mapping[], lists: ListBinding[]) {
  const targets = listBindingTargets(template, lists);
  return mappings.filter((mapping) => !targets.covers(mapping));
}

export function WorkflowEditor({
  workflow,
  importedDraft,
  settings,
  onClose,
  ...view
}: ViewProps & {
  workflow?: Workflow;
  importedDraft?: PortableWorkflowDraft;
  settings: Settings;
  onClose: () => void;
}) {
  const initialSource = workflow ?? importedDraft;
  const [draft, setDraft] = useState<WorkflowDraft>(() =>
    initialSource
      ? { ...initialSource, listBindings: initialSource.listBindings ?? [] }
      : newWorkflowDraft(),
  );
  const [json, setJson] = useState(
    initialSource ? JSON.stringify(initialSource.template, null, 2) : '',
  );
  const [sourceCanvas, setSourceCanvas] = useState(initialSource?.sourceCanvas);
  const [conversionProblems, setConversionProblems] = useState<string[]>([]);
  const [showJson, setShowJson] = useState(!initialSource);
  const [importRevision, setImportRevision] = useState(0);
  const [durationOptionsText, setDurationOptionsText] = useState(
    initialSource?.durationOptions.join(', ') ?? '',
  );
  const [section, setSection] = useState('general');
  const [activeBinding, setActiveBinding] = useState<string | null>(null);
  const [analysisModel, setAnalysisModel] = useState(() => defaultAnalysisModel(settings));
  const [analysis, setAnalysis] = useState<BindingAnalysis | null>(null);

  const [runningHubId, setRunningHubId] = useState(initialSource?.runningHubWorkflowId ?? '');

  const template = useMemo(() => parseApiWorkflow(json) ?? {}, [json]);
  const [modelEdits, setModelEdits] = useState(() =>
    dependencyEdits(
      initialSource
        ? detectModelDependencies(initialSource.template, initialSource.outputNodes)
        : [],
      initialSource?.modelDependencies,
    ),
  );
  const detectedModels = useMemo(
    () => detectModelDependencies(template, draft.outputNodes),
    [template, draft.outputNodes],
  );
  const dependencies = applyDependencyEdits(detectedModels, modelEdits);
  // 指定 RunningHub（或默认服务是 RunningHub）时，工作流从 RunningHub 按工作流 ID 获取。
  const effectiveServiceId = draft.serviceId ?? settings.activeComfyServiceId;
  const usesRunningHub =
    settings.services.find((service) => service.id === effectiveServiceId)?.runningHub === true;
  const nodeCount = Object.keys(template).length;
  const documentVersion = useRef({ json, sourceCanvas, effectiveServiceId });
  documentVersion.current = { json, sourceCanvas, effectiveServiceId };
  const listBindings = draft.listBindings ?? [];
  const detectedLists = useMemo(() => detectListBindings(template), [template]);
  const gaps = bindingGaps(draft);
  const models = availableModelChoices(settings.providers).map(({ provider, model }) => ({
    value: provider.id + '/' + model.id,
    label: provider.name + ' / ' + (model.name || model.model),
  }));
  // AI 分析期间内容若有变化，旧建议不再应用。
  const fingerprint = useRef('');
  fingerprint.current = JSON.stringify({
    json,
    outputType: draft.outputType,
    mappings: draft.mappings,
    listBindings,
  });

  function patch(change: Partial<WorkflowDraft>) {
    setDraft((current) => ({ ...current, ...change }));
  }

  /**
   * 载入新的工作流文本。首次得到有效模板时自动勾选保存类输出节点，
   * 并启用识别出的参考图列表，用户仍可在对应区域停用或调整。
   */
  function applyJson(text: string, imported = false, outputs: string[] = []) {
    setJson(text);
    const parsed = parseApiWorkflow(text);
    if (!parsed || !Object.keys(parsed).length) return;
    setDraft((current) => {
      const next = { ...current };
      if (imported) {
        const sameNode = (id: string) =>
          parsed[id] && parsed[id].class_type === template[id]?.class_type;
        next.outputNodes = current.outputNodes.filter(sameNode);
        next.mappings = current.mappings.filter(
          (mapping) =>
            sameNode(mapping.nodeId) && Object.hasOwn(parsed[mapping.nodeId].inputs, mapping.input),
        );
        next.listBindings = current.listBindings?.filter(
          (binding) => sameNode(binding.nodeId) && sameNode(binding.loader.nodeId),
        );
      }
      if (!next.outputNodes.length)
        next.outputNodes = outputs.length ? outputs : detectOutputNodes(parsed);
      if (!next.listBindings?.length) {
        const imageLists = detectListBindings(parsed).filter(
          (binding) => binding.mediaKind === 'image',
        );
        next.listBindings = imageLists;
        next.mappings = withoutListTargets(parsed, next.mappings, imageLists);
      }
      return next;
    });
  }

  function changeListBindings(next: ListBinding[]) {
    patch({ listBindings: next, mappings: withoutListTargets(template, draft.mappings, next) });
  }

  function acceptCanvas(canvas: CanvasWorkflow, definitions: NodeDefinitions) {
    const result = convertCanvas(canvas, definitions);
    setSourceCanvas(canvas);
    setConversionProblems(result.problems);
    setShowJson(false);
    if (result.template)
      applyJson(JSON.stringify(result.template, null, 2), true, result.outputNodes);
    else setJson('');
  }

  function importJson(companion = false) {
    return view.run(async () => {
      const selected = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('选择工作流 JSON'),
          kind: 'open',
          extensions: ['json'],
        }),
      );
      if (!selected) return;
      const text = await unwrap(window.studio.desktop.readJson({ path: selected.paths[0] }));
      if (!companion) {
        const portable = parsePortableWorkflow(text);
        if (portable) {
          setDraft((current) => ({
            ...portable,
            id: current.id,
            revision: current.revision,
            serviceId: current.serviceId,
          }));
          setJson(JSON.stringify(portable.template, null, 2));
          setSourceCanvas(portable.sourceCanvas);
          setDurationOptionsText(portable.durationOptions.join(', '));
          setRunningHubId(portable.runningHubWorkflowId ?? '');
          setModelEdits(
            dependencyEdits(
              detectModelDependencies(portable.template, portable.outputNodes),
              portable.modelDependencies,
            ),
          );
          setConversionProblems([]);
          setShowJson(false);
          setImportRevision((revision) => revision + 1);
          return;
        }
      }
      const file = readWorkflowFile(text);
      if (
        companion &&
        (file.kind !== 'api' ||
          !sourceCanvas ||
          !pairedTemplateMatches(sourceCanvas, file.template))
      )
        throw new Error(uiText('请选择同一张画布的 API 导出文件，节点编号和类型需要对应。'));
      if (file.kind === 'api') {
        if (!companion) setSourceCanvas(undefined);
        setConversionProblems([]);
        setShowJson(false);
        applyJson(text, true);
      } else {
        let definitions: NodeDefinitions = {};
        if (effectiveServiceId && !usesRunningHub && window.studio.workflows.nodeDefinitions) {
          const cached = await window.studio.workflows
            .nodeDefinitions({ serviceId: effectiveServiceId })
            .catch(() => undefined);
          if (cached?.ok) definitions = cached.value;
        }
        acceptCanvas(file.canvas, definitions);
      }
      setImportRevision((revision) => revision + 1);
    });
  }

  function syncDefinitions() {
    return view.run(async () => {
      if (!effectiveServiceId || !sourceCanvas) return;
      const definitions = await unwrap(
        window.studio.workflows.nodeDefinitions({ serviceId: effectiveServiceId, refresh: true }),
      );
      const current = documentVersion.current;
      if (
        current.sourceCanvas !== sourceCanvas ||
        current.effectiveServiceId !== effectiveServiceId ||
        current.json !== json
      )
        return;
      acceptCanvas(sourceCanvas, definitions);
    });
  }

  function editConstant(nodeId: string, input: string, value: string | number | boolean) {
    const node = template[nodeId];
    const changed = {
      ...template,
      [nodeId]: { ...node, inputs: { ...node.inputs, [input]: value } },
    };
    setJson(JSON.stringify(changed, null, 2));
  }

  function bindInput(nodeId: string, input: string, source: string) {
    const mappings = draft.mappings.filter(
      (mapping) => mapping.nodeId !== nodeId || mapping.input !== input,
    );
    if (source)
      mappings.push({
        nodeId,
        input,
        source,
        transform: 'identity',
        ...(source === 'referenceImages' ? { referenceIndex: 0 } : {}),
      });
    patch({ mappings });
  }

  /**
   * 按 RunningHub 工作流 ID 获取 API 格式工作流，之后与导入 ComfyUI 工作流一样绑定参数。
   * 提交任务时也提交到这个工作流，所以编号随工作流一起保存。
   */
  function fetchRunningHubWorkflow() {
    return view.run(async () => {
      const fetched = await unwrap(
        window.studio.cloud.runningHubWorkflow({ workflowId: runningHubId }),
      );
      setSourceCanvas(undefined);
      setConversionProblems([]);
      setShowJson(false);
      setImportRevision((revision) => revision + 1);
      applyJson(JSON.stringify(fetched.template, null, 2), true);
      setDraft((current) => ({
        ...current,
        runningHubWorkflowId: fetched.workflowId,
        name: current.name || `RunningHub ${fetched.workflowId}`,
      }));
    });
  }

  function autoBind() {
    return view.run(async () => {
      setAnalysis(null);
      if (!nodeCount) {
        setSection('workflow');
        throw new Error(uiText('请先导入有效的 API 格式工作流。'));
      }
      const before = fingerprint.current;
      const [providerId, modelId] = analysisModel.split('/');
      const result = await unwrap(
        window.studio.workflows.autoBind({
          template,
          outputType: draft.outputType,
          modelRef: providerId ? { providerId, modelId } : undefined,
        }),
      );
      if (before !== fingerprint.current) {
        throw new Error(uiText('分析期间工作流内容已改变，未应用旧建议，请重新分析。'));
      }
      const suggestions = withoutListTargets(template, result.mappings, listBindings);
      setDraft((current) => ({
        ...current,
        mappings: mergeSuggestedBindings(current.mappings, suggestions).mappings,
      }));
      setAnalysis(result);
    });
  }

  function save() {
    return view.run(async () => {
      if (!draft.name.trim()) {
        setSection('general');
        throw new Error(uiText('请填写工作流名称。'));
      }
      const parsed = parseApiWorkflow(json);
      if (conversionProblems.length || !parsed || !Object.keys(parsed).length) {
        setSection('workflow');
        throw new Error(
          conversionProblems.length
            ? uiText('画布可预览。请同步节点定义或补充同一工作流的 API 文件后保存。')
            : uiText('请导入或粘贴有效的 API 格式工作流 JSON。'),
        );
      }
      if (draft.mappings.some((mapping) => !!mapping.nodeId !== !!mapping.input)) {
        setSection('parameters');
        throw new Error(uiText('请为已选择的节点填写对应输入，或移除该目标。'));
      }
      const mappings = draft.mappings.filter((mapping) => mapping.nodeId && mapping.input);
      const durationOptions = durationOptionsText
        .split(/[,，\s]+/)
        .filter(Boolean)
        .map(Number);
      const result = await window.studio.workflows.save({
        ...draft,
        template: parsed,
        sourceCanvas,
        mappings,
        modelDependencies: dependencies,
        durationOptions,
      } as Workflow);
      if (!result.ok) {
        const invalidSection = validationSections[result.error.code];
        if (invalidSection) setSection(invalidSection);
        throw new Error(result.error.message);
      }
      await view.refresh();
      onClose();
    });
  }

  const autoBindToolbar = (
    <div className="row">
      <NativeSelect
        aria-label={uiText('AI 绑定分析模型')}
        value={analysisModel}
        onChange={(event) => setAnalysisModel(event.target.value)}
        disabled={view.busy}
      >
        <option value="">{uiText('工作站默认模型')}</option>
        {models.map((model) => (
          <option key={model.value} value={model.value}>
            {model.label}
          </option>
        ))}
      </NativeSelect>
      <Button
        small
        disabled={view.busy || !nodeCount || !models.length}
        title={models.length ? undefined : uiText('请先在 LLM 提供商中添加模型')}
        onClick={autoBind}
      >
        <Sparkles size={15} />
        {uiText('AI 自动绑定')}
      </Button>
    </div>
  );

  return (
    <Modal
      title={workflow ? uiText('编辑工作流') : uiText('新增 ComfyUI 工作流')}
      wide
      onClose={onClose}
    >
      <Tabs
        className="workflow-editor"
        orientation="vertical"
        value={section}
        onValueChange={setSection}
      >
        <TabsList className="workflow-editor-nav" aria-label={uiText('工作流编辑分类')}>
          {editorSections.map(({ id, label, icon: Icon }) => (
            <TabsTrigger key={id} value={id}>
              <Icon aria-hidden="true" />
              {uiText(label)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent className="workflow-editor-page" value="general">
          <section className="workflow-editor-section" aria-label={uiText('基本信息')}>
            <div className="workflow-editor-section-heading">
              <h3>{uiText('基本信息')}</h3>
            </div>
            <div className="form-grid">
              <Field label={uiText('工作流名称')}>
                <Input
                  value={draft.name}
                  onChange={(event) => patch({ name: event.target.value })}
                />
              </Field>
              <Field label={uiText('ComfyUI 服务')}>
                <ServiceSelect
                  settings={settings}
                  serviceId={draft.serviceId}
                  onChange={(serviceId) => patch({ serviceId })}
                />
              </Field>
              <Field label={uiText('输出类型')}>
                <NativeSelect
                  value={draft.outputType}
                  onChange={(event) =>
                    patch({ outputType: event.target.value as Workflow['outputType'] })
                  }
                >
                  <option value="video">{uiText('视频')}</option>
                  <option value="image">{uiText('图片')}</option>
                  <option value="audio">{uiText('语音 / 音频')}</option>
                </NativeSelect>
              </Field>
            </div>
          </section>
          <CapabilitySection
            draft={{ ...draft, template }}
            durationOptionsText={durationOptionsText}
            onChange={patch}
            onDurationOptionsChange={setDurationOptionsText}
          />
        </TabsContent>
        <TabsContent className="workflow-editor-page" value="workflow" keepMounted>
          <section className="workflow-editor-section" aria-label={uiText('工作流文件')}>
            <div className="workflow-editor-section-heading">
              <h3>{uiText('工作流文件')}</h3>
              <span className="muted">
                {nodeCount
                  ? uiText('{0} 个执行节点', nodeCount)
                  : sourceCanvas
                    ? uiText('{0} 个画布节点', sourceCanvas.nodes.length)
                    : uiText('尚未导入')}
              </span>
              {!usesRunningHub && (
                <Button small onClick={() => importJson()}>
                  <Upload size={14} />
                  {uiText('选择 JSON 文件')}
                </Button>
              )}
            </div>
            {usesRunningHub && (
              <div className="row">
                <Input
                  aria-label={uiText('RunningHub 工作流 ID')}
                  inputMode="numeric"
                  placeholder={uiText('RunningHub 工作流 ID（工作流页面地址末尾的数字）')}
                  value={runningHubId}
                  onChange={(event) => setRunningHubId(event.target.value)}
                />
                <Button
                  small
                  disabled={view.busy || !runningHubId.trim()}
                  onClick={fetchRunningHubWorkflow}
                >
                  <Download size={14} />
                  {draft.runningHubWorkflowId ? uiText('重新获取') : uiText('获取工作流')}
                </Button>
              </div>
            )}
            {usesRunningHub && draft.runningHubWorkflowId && (
              <p className="muted">
                {uiText(
                  '已获取 RunningHub 工作流 {0}，任务会提交到这个工作流；该工作流需在 RunningHub 上保存并手动运行过一次。',
                  draft.runningHubWorkflowId,
                )}
              </p>
            )}
            {conversionProblems.length > 0 && (
              <div className="graph-source-status">
                <details>
                  <summary>{uiText('待转换 · 查看 {0} 项原因', conversionProblems.length)}</summary>
                  <ul>
                    {conversionProblems.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                </details>
                <div className="row">
                  <Button
                    small
                    disabled={!effectiveServiceId || usesRunningHub || view.busy}
                    title={uiText('从已连接的 ComfyUI 获取节点定义')}
                    onClick={syncDefinitions}
                  >
                    {uiText('同步节点定义')}
                  </Button>
                  <Button small disabled={view.busy} onClick={() => importJson(true)}>
                    {uiText('补充 API 文件')}
                  </Button>
                </div>
              </div>
            )}
            {section === 'workflow' && (nodeCount > 0 || sourceCanvas) && (
              <WorkflowGraph
                key={importRevision}
                template={template}
                canvas={sourceCanvas}
                outputNodes={draft.outputNodes}
                mappings={draft.mappings}
                lists={listBindings}
                onConstant={editConstant}
                onBinding={bindInput}
                onParameters={(source) => {
                  setSection('parameters');
                  setActiveBinding(source);
                }}
              />
            )}
            {!conversionProblems.length && (
              <details
                className="graph-json"
                open={showJson}
                onToggle={(event) => setShowJson(event.currentTarget.open)}
              >
                <summary>API JSON</summary>
                <Textarea
                  className="code-input"
                  aria-label={uiText('工作流 API JSON')}
                  rows={5}
                  value={json}
                  onChange={(event) => {
                    const text = event.target.value;
                    const parsed = parseApiWorkflow(text);
                    if (sourceCanvas && parsed && !pairedTemplateMatches(sourceCanvas, parsed))
                      setSourceCanvas(undefined);
                    applyJson(text);
                  }}
                  placeholder={
                    usesRunningHub
                      ? uiText('填写 RunningHub 工作流 ID 后点“获取工作流”')
                      : uiText('粘贴 ComfyUI 导出的 API 格式工作流 JSON')
                  }
                />
              </details>
            )}
          </section>
          {!conversionProblems.length && (
            <OutputNodeSection
              template={template}
              outputNodes={draft.outputNodes}
              onChange={(outputNodes) => patch({ outputNodes })}
            />
          )}
        </TabsContent>
        <TabsContent className="workflow-editor-page" value="models">
          <ModelDependencySection
            dependencies={dependencies}
            registeredModels={settings.registeredModels ?? []}
            refresh={view.refresh}
            onChange={(items) => setModelEdits(dependencyEdits(detectedModels, items))}
            run={view.run}
          />
        </TabsContent>
        <TabsContent className="workflow-editor-page" value="parameters">
          <ParameterBindingSection
            activeSource={activeBinding}
            setActiveSource={setActiveBinding}
            template={template}
            draft={draft}
            onMappingsChange={(mappings) => patch({ mappings })}
            toolbar={autoBindToolbar}
          >
            {(fixedReferenceSettings) => (
              <ListBindingSection
                activeSource={activeBinding}
                setActiveSource={setActiveBinding}
                fixedReferenceSettings={fixedReferenceSettings}
                fixedMappings={draft.mappings.filter(
                  (mapping) => mapping.source === 'referenceImages',
                )}
                template={template}
                listBindings={listBindings}
                detected={detectedLists}
                onChange={changeListBindings}
              />
            )}
          </ParameterBindingSection>
          <ExposedParamsSection
            template={template}
            exposedParams={draft.exposedParams ?? []}
            onChange={(exposedParams) => patch({ exposedParams })}
          />
          {analysis && <BindingAnalysisDetails analysis={analysis} />}
        </TabsContent>
      </Tabs>
      <div className="modal-actions workflow-editor-actions">
        <span
          className={gaps.length ? 'workflow-editor-gaps is-warning' : 'workflow-editor-gaps muted'}
          title={gaps.join('\n')}
        >
          {gaps.length
            ? uiText('{0} 项绑定待补充（悬停查看）', gaps.length)
            : uiText('当前生成方式所需参数均已绑定')}
        </span>
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button primary disabled={view.busy} onClick={save}>
          {workflow ? uiText('保存修改') : uiText('保存工作流')}
        </Button>
      </div>
    </Modal>
  );
}

function defaultAnalysisModel(settings: Settings) {
  const reference = settings.defaultModelRef;
  if (!reference) return '';
  const available = availableModelChoices(settings.providers).some(
    ({ provider, model }) => provider.id === reference.providerId && model.id === reference.modelId,
  );
  return available ? `${reference.providerId}/${reference.modelId}` : '';
}

/** Field 会注入 id 关联标签，这里转交给实际的下拉框。 */
function ServiceSelect({
  id,
  settings,
  serviceId,
  onChange,
}: {
  id?: string;
  settings: Settings;
  serviceId?: string;
  onChange: (serviceId: string | undefined) => void;
}) {
  const enabledServices = settings.services.filter((service) => service.enabled);
  const unavailable = !!serviceId && !enabledServices.some((service) => service.id === serviceId);
  return (
    <NativeSelect
      id={id}
      value={serviceId ?? ''}
      onChange={(event) => onChange(event.target.value || undefined)}
    >
      <option value="">{uiText('使用系统默认服务')}</option>
      {unavailable && <option value={serviceId}>{uiText('指定服务不可用，请重新选择')}</option>}
      {enabledServices.map((service) => (
        <option key={service.id} value={service.id}>
          {service.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function BindingAnalysisDetails({ analysis }: { analysis: BindingAnalysis }) {
  const hasDetails = analysis.warnings.length > 0 || analysis.notes.length > 0;
  return (
    <div className="binding-analysis">
      <p className="success-text">
        {uiText(
          '已用 {0} 补充可识别的绑定，已有目标保持不变。请检查后再保存。',
          analysis.modelName,
        )}
      </p>
      {hasDetails && (
        <details>
          <summary>{uiText('查看分析依据与需核对项')}</summary>
          {analysis.warnings.map((message, index) => (
            <p key={'warning' + index}>{message}</p>
          ))}
          {analysis.notes.map((message, index) => (
            <p className="muted" key={'note' + index}>
              {message}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
