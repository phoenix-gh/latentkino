/**
 * 可移植工作流导入与导出格式。
 * 导出时剥离本机实体 ID、版本号与本地 ComfyUI 服务绑定，仅保留可复用的节点模板、参数映射、
 * 模型依赖与高级配置，方便在官网工作流库或其他设备手动导入复用。
 */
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
import { dependencySchema, type ModelDependency } from './model-dependencies';
import { isApiWorkflow } from './template-nodes';

export const PORTABLE_WORKFLOW_SCHEMA = 'mk-studio-workflow-v1' as const;

const VALID_MODES = new Set<Mode>(['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference']);

export type PortableWorkflowDraft = Omit<Workflow, 'id' | 'revision' | 'createdAt' | 'updatedAt'>;

export interface PortableWorkflowFile extends PortableWorkflowDraft {
  schemaVersion: typeof PORTABLE_WORKFLOW_SCHEMA;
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
export function serializePortableWorkflow(workflow: Workflow): string {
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
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * 尝试把文本解析为 MK Video Studio 导出的完整工作流配置包。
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
