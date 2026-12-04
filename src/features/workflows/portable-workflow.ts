/**
 * 可移植工作流导入与导出格式。
 * 导出时剥离本机实体 ID、版本号与本地 ComfyUI 服务绑定，仅保留可复用的节点模板、参数映射、
 * 模型依赖与高级配置，方便在官网工作流库或其他设备手动导入复用。
 */
import {
  dependencyKey,
  modelCatalog,
  modelSchema,
  pluginRepoSchema,
  type CatalogModel,
} from '../../shared/colab-library';
import type {
  ApiWorkflow,
  AudioWorkflowCapabilities,
  ExposedWorkflowParam,
  ListBinding,
  Mapping,
  Mode,
  Workflow,
} from '../../shared/domain';
import { canvasSchema, type CanvasWorkflow } from './canvas-workflow';
import {
  dependencySchema,
  detectModelDependencies,
  matchDependency,
  type ModelDependency,
} from './model-dependencies';
import { detectOutputNodes, isApiWorkflow } from './template-nodes';

export const PORTABLE_WORKFLOW_SCHEMA = 'mk-studio-workflow-v1' as const;

const VALID_MODES = new Set<Mode>(['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference']);

export type PortableWorkflowDraft = Omit<
  Workflow,
  'id' | 'revision' | 'createdAt' | 'updatedAt'
> & {
  /** 可选携带的依赖插件 GitHub 仓库列表，导入时自动补齐本地插件源与云 GPU 共享清单。 */
  pluginDependencies?: string[];
  /** 可选携带的依赖模型下载地址列表，导入时自动补齐本地模型源。 */
  modelSources?: CatalogModel[];
};

export interface PortableWorkflowFile extends PortableWorkflowDraft {
  schemaVersion: typeof PORTABLE_WORKFLOW_SCHEMA;
}

export interface PortableWorkflowExportOptions {
  registeredModels?: CatalogModel[];
  pluginDependencies?: string[];
}

/** 根据工作流名称生成跨平台安全的默认导出文件名（始终以 .json 结尾）。 */
export function buildWorkflowExportFileName(name: string): string {
  const sanitized = name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  const baseName = sanitized || 'mk-workflow';
  return `${baseName}.json`;
}

/** 将本机已配置的工作流序列化为可移植 JSON 文本（不包含本机 serviceId 与数据库 ID）。 */
export function serializePortableWorkflow(
  workflow: Workflow,
  options: PortableWorkflowExportOptions = {},
): string {
  const payload: PortableWorkflowFile = {
    schemaVersion: PORTABLE_WORKFLOW_SCHEMA,
    name: workflow.name,
    outputType: workflow.outputType,
    modes: workflow.modes,
    template: workflow.template,
    mappings: workflow.mappings,
    outputNodes: workflow.outputNodes,
    maxSeconds: workflow.maxSeconds,
    durationOptions: workflow.durationOptions,
    maxReferences: workflow.maxReferences,
    continuation: workflow.continuation,
    enabled: workflow.enabled,
  };
  if (workflow.audioCapabilities) payload.audioCapabilities = workflow.audioCapabilities;
  if (workflow.exposedParams?.length) payload.exposedParams = workflow.exposedParams;
  if (workflow.sourceCanvas) payload.sourceCanvas = workflow.sourceCanvas;
  if (workflow.listBindings?.length) payload.listBindings = workflow.listBindings;
  if (workflow.modelDependencies?.length) payload.modelDependencies = workflow.modelDependencies;
  if (workflow.minSeconds !== undefined) payload.minSeconds = workflow.minSeconds;
  if (workflow.widthMultiple !== undefined) payload.widthMultiple = workflow.widthMultiple;
  if (workflow.heightMultiple !== undefined) payload.heightMultiple = workflow.heightMultiple;
  if (workflow.promptAdapterId) payload.promptAdapterId = workflow.promptAdapterId;
  if (workflow.runningHubWorkflowId) payload.runningHubWorkflowId = workflow.runningHubWorkflowId;

  // 自动打包匹配到的模型下载源，确保导入到其他设备或上传官网时不再丢地址。
  const dependencies =
    workflow.modelDependencies ?? detectModelDependencies(workflow.template, workflow.outputNodes);
  if (dependencies.length && options.registeredModels) {
    const catalog = modelCatalog(options.registeredModels);
    const bundledSources = new Map<string, CatalogModel>();
    for (const dependency of dependencies) {
      const matched = matchDependency(dependency, catalog).entry?.model;
      if (matched) {
        bundledSources.set(dependencyKey(matched), {
          category: matched.category,
          name: matched.name,
          url: matched.url,
        });
      }
    }
    if (bundledSources.size) payload.modelSources = [...bundledSources.values()];
  }
  const normalizedPlugins = (options.pluginDependencies ?? [])
    .map((repo) => pluginRepoSchema.safeParse(repo))
    .filter((result) => result.success)
    .map((result) => result.data);
  if (normalizedPlugins.length) {
    payload.pluginDependencies = [...new Set(normalizedPlugins)];
  }
  return `${JSON.stringify(payload, null, 2)}\n`;
}

const catalogModelSchema = modelSchema.omit({ cache: true });

function parsePluginDependencies(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Map<string, string>();
  for (const item of raw) {
    const rawRepo =
      typeof item === 'string'
        ? item
        : item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).repo === 'string'
          ? String((item as Record<string, unknown>).repo)
          : '';
    const parsed = pluginRepoSchema.safeParse(rawRepo);
    if (parsed.success && !seen.has(parsed.data.toLowerCase())) {
      seen.set(parsed.data.toLowerCase(), parsed.data);
    }
  }
  return seen.size ? [...seen.values()] : undefined;
}

function parseModelSources(raw: unknown): CatalogModel[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Map<string, CatalogModel>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url : record.sourceUrl;
    const parsed = catalogModelSchema.safeParse({
      category: record.category,
      name: record.name,
      url,
    });
    if (parsed.success) {
      seen.set(dependencyKey(parsed.data), parsed.data);
    }
  }
  return seen.size ? [...seen.values()] : undefined;
}

/** 将官网 /api/workflows 返回的单条记录（含 workflowJson、models、plugins）转为标准工作流草稿。 */
export function parseWebHubWorkflowRecord(
  raw: Record<string, unknown>,
): PortableWorkflowDraft | null {
  const workflowJsonText =
    typeof raw.workflowJson === 'string'
      ? raw.workflowJson
      : raw.workflowJson && typeof raw.workflowJson === 'object'
        ? JSON.stringify(raw.workflowJson)
        : '';
  if (!workflowJsonText.trim()) return null;

  const extraPlugins = parsePluginDependencies(raw.plugins ?? raw.pluginDependencies);
  const extraModelSources = parseModelSources(raw.models ?? raw.modelSources);
  const extraModelDeps: ModelDependency[] = Array.isArray(raw.models)
    ? raw.models
        .map((item) => dependencySchema.safeParse(item))
        .filter((result) => result.success)
        .map((result) => result.data)
    : [];

  // 优先按内嵌的 MK 桌面端完整绑定包解析；若为原始 ComfyUI API JSON 则直接封装成草稿。
  let draft = parsePortableWorkflow(workflowJsonText);
  if (!draft) {
    let inner: unknown;
    try {
      inner = JSON.parse(workflowJsonText);
    } catch {
      return null;
    }
    if (!isApiWorkflow(inner) || !Object.keys(inner).length) return null;
    const outputNodes = detectOutputNodes(inner);
    draft = {
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
      serviceId: undefined,
      outputType: 'video',
      modes: ['I2VA'],
      template: inner,
      mappings: [],
      listBindings: [],
      outputNodes,
      modelDependencies: detectModelDependencies(inner, outputNodes),
      maxSeconds: 10,
      minSeconds: 1,
      durationOptions: [],
      maxReferences: 4,
      widthMultiple: 8,
      heightMultiple: 8,
      continuation: false,
      enabled: true,
    };
  }

  const mergedPlugins = parsePluginDependencies([
    ...(draft.pluginDependencies ?? []),
    ...(extraPlugins ?? []),
  ]);
  const mergedSources = parseModelSources([
    ...(draft.modelSources ?? []),
    ...(extraModelSources ?? []),
  ]);
  const mergedDepsMap = new Map<string, ModelDependency>();
  for (const dep of [...(draft.modelDependencies ?? []), ...extraModelDeps]) {
    mergedDepsMap.set(dependencyKey(dep), dep);
  }
  const mergedDeps = mergedDepsMap.size ? [...mergedDepsMap.values()] : draft.modelDependencies;

  return {
    ...draft,
    name: draft.name || (typeof raw.name === 'string' ? raw.name.trim() : ''),
    modelDependencies: mergedDeps,
    pluginDependencies: mergedPlugins,
    modelSources: mergedSources,
  };
}

/**
 * 尝试把文本解析为 MK Video Studio 导出的完整工作流配置包（也兼容从官网下载的工作流 JSON）。
 * 若不是本工具导出格式（例如原始 ComfyUI API / 画布 JSON），返回 null 交由上层按普通工作流处理。
 */
export function parsePortableWorkflow(text: string): PortableWorkflowDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;

  // 兼容直接从官网 /api/workflows?slug=... 下载的工作流响应包。
  if (
    raw.schemaVersion === 'mk-workflow-hub-v1' &&
    raw.item &&
    typeof raw.item === 'object' &&
    !Array.isArray(raw.item)
  ) {
    return parseWebHubWorkflowRecord(raw.item as Record<string, unknown>);
  }
  if (typeof raw.slug === 'string' && typeof raw.workflowJson === 'string' && !raw.template) {
    return parseWebHubWorkflowRecord(raw);
  }
  const hasPortableMarker =
    raw.schemaVersion === PORTABLE_WORKFLOW_SCHEMA ||
    (typeof raw.name === 'string' &&
      raw.template !== undefined &&
      (Array.isArray(raw.mappings) ||
        typeof raw.outputType === 'string' ||
        Array.isArray(raw.outputNodes)));
  if (!hasPortableMarker) return null;
  if (!isApiWorkflow(raw.template) || !Object.keys(raw.template).length) return null;

  const template: ApiWorkflow = raw.template;
  const outputType: Workflow['outputType'] =
    raw.outputType === 'image' || raw.outputType === 'audio' ? raw.outputType : 'video';
  const rawModes = Array.isArray(raw.modes)
    ? raw.modes.filter(
        (item): item is Mode => typeof item === 'string' && VALID_MODES.has(item as Mode),
      )
    : [];
  const modes: Mode[] = rawModes.length ? rawModes : ['I2VA'];
  const mappings: Mapping[] = Array.isArray(raw.mappings)
    ? (raw.mappings.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).source === 'string' &&
          typeof (item as Record<string, unknown>).nodeId === 'string' &&
          typeof (item as Record<string, unknown>).input === 'string',
      ) as Mapping[])
    : [];
  const listBindings: ListBinding[] = Array.isArray(raw.listBindings)
    ? (raw.listBindings.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).nodeId === 'string',
      ) as ListBinding[])
    : [];
  const exposedParams: ExposedWorkflowParam[] | undefined = Array.isArray(raw.exposedParams)
    ? (raw.exposedParams.filter(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).id === 'string' &&
          typeof (item as Record<string, unknown>).nodeId === 'string',
      ) as ExposedWorkflowParam[])
    : undefined;
  const outputNodes: string[] = Array.isArray(raw.outputNodes)
    ? raw.outputNodes.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const modelDependencies: ModelDependency[] | undefined = Array.isArray(raw.modelDependencies)
    ? raw.modelDependencies
        .map((item) => dependencySchema.safeParse(item))
        .filter((result) => result.success)
        .map((result) => result.data)
    : undefined;
  const parsedCanvas = raw.sourceCanvas ? canvasSchema.safeParse(raw.sourceCanvas) : null;
  const sourceCanvas: CanvasWorkflow | undefined = parsedCanvas?.success
    ? parsedCanvas.data
    : undefined;
  const durationOptions: number[] = Array.isArray(raw.durationOptions)
    ? raw.durationOptions.filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value),
      )
    : [];

  return {
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    serviceId: undefined,
    outputType,
    audioCapabilities:
      raw.audioCapabilities && typeof raw.audioCapabilities === 'object'
        ? (raw.audioCapabilities as AudioWorkflowCapabilities)
        : undefined,
    exposedParams,
    modes,
    template,
    sourceCanvas,
    mappings,
    listBindings,
    modelDependencies,
    pluginDependencies: parsePluginDependencies(raw.pluginDependencies ?? raw.plugins),
    modelSources: parseModelSources(raw.modelSources ?? raw.models),
    outputNodes,
    maxSeconds:
      typeof raw.maxSeconds === 'number' && Number.isFinite(raw.maxSeconds) ? raw.maxSeconds : 10,
    minSeconds:
      typeof raw.minSeconds === 'number' && Number.isFinite(raw.minSeconds) ? raw.minSeconds : 1,
    durationOptions,
    maxReferences:
      typeof raw.maxReferences === 'number' && Number.isFinite(raw.maxReferences)
        ? raw.maxReferences
        : 4,
    widthMultiple:
      typeof raw.widthMultiple === 'number' && Number.isFinite(raw.widthMultiple)
        ? raw.widthMultiple
        : 8,
    heightMultiple:
      typeof raw.heightMultiple === 'number' && Number.isFinite(raw.heightMultiple)
        ? raw.heightMultiple
        : 8,
    continuation: Boolean(raw.continuation),
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    promptAdapterId:
      typeof raw.promptAdapterId === 'string' && raw.promptAdapterId.trim()
        ? raw.promptAdapterId.trim()
        : undefined,
    runningHubWorkflowId:
      typeof raw.runningHubWorkflowId === 'string' && raw.runningHubWorkflowId.trim()
        ? raw.runningHubWorkflowId.trim()
        : undefined,
  };
}
