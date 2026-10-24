import type { Entity, JobStatus, Asset } from '../../shared/domain';
export interface ImageCreation extends Entity {
  projectId: string;
  assetId?: string;
  source: 'workflow' | 'openai';
  prompt: string;
  name: string;
  assetType: Asset['type'];
  workflowId?: string;
  providerId?: string;
  model?: string;
  size: string;
  jobId?: string;
  finalPrompt?: string;
  recoveryAvailable?: boolean;
  status: JobStatus;
  error?: string;
  fileIds: string[];
  saved: Record<string, string>;
}
export type ImageCreationInput = Pick<
  ImageCreation,
  'projectId' | 'source' | 'prompt' | 'name' | 'assetType' | 'size'
> &
  Partial<Pick<ImageCreation, 'assetId' | 'workflowId' | 'providerId' | 'model'>>;
