export interface LlmLogContext {
  stage?: string;
  projectId?: string;
  projectName?: string;
  videoId?: string;
  videoTitle?: string;
  segmentId?: string;
  segmentTitle?: string;
  mode?: string;
  template?: {
    key: string;
    label: string;
    revision: number;
    customized: boolean;
    /** 模板实际来源：override（编辑草稿）/ custom（自定义）/ builtin（内置文件）。 */
    source?: string;
    /** 内置模板文件路径，即模板编号（ADR-0003）。 */
    path?: string;
    sourcePresetVersionId?: string;
    operationRevision?: string;
    profileId?: string;
    profileRevision?: number;
    /** 本次使用的模型适配器版本与执行动作（oneStep / describe / adapt）。 */
    adapterVersionId?: string;
    step?: string;
    productionMode?: string;
  };
}
export interface LlmLogEntry {
  id: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: 'pending' | 'succeeded' | 'failed' | 'interrupted';
  provider: string;
  model: string;
  endpoint: string;
  context: LlmLogContext;
  request: Record<string, unknown>;
  response?: unknown;
  httpStatus?: number;
  error?: string;
}
export type LlmLogSummary = Omit<LlmLogEntry, 'request' | 'response'>;
