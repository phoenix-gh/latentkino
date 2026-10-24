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
    sourcePresetVersionId?: string;
    operationRevision?: string;
    profileId?: string;
    profileRevision?: number;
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
