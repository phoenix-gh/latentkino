import type { Entity, JobStatus, Asset, AssetEditableContent } from '../../shared/domain';
export interface ImageCreation extends Entity {
  projectId: string;
  assetId?: string;
  source: 'workflow' | 'openai';
  prompt: string;
  name: string;
  assetType: Asset['type'];
  workflowId?: string;
  providerId?: string;
  modelId?: string;
  model?: string;
  apiTimeoutMs?: number;
  size: string;
  referenceImageIds?: string[];
  jobId?: string;
  finalPrompt?: string;
  promptFormat?: Asset['promptFormat'];
  brief?: string;
  design?: string;
  templateSelections?: Asset['templateSelections'];
  promptDesignRevision?: string;
  /** 独立图片创作提交时冻结的内容；旧记录缺省，不用保存时的素材内容补齐。 */
  contentSnapshot?: AssetEditableContent;
  recoveryAvailable?: boolean;
  status: JobStatus;
  followUpStoppedAt?: string;
  error?: string;
  fileIds: string[];
  saved: Record<string, string>;
}
export type ImageCreationInput = Pick<
  ImageCreation,
  'projectId' | 'source' | 'prompt' | 'name' | 'assetType' | 'size'
> &
  Partial<
    Pick<
      ImageCreation,
      | 'referenceImageIds'
      | 'assetId'
      | 'workflowId'
      | 'providerId'
      | 'modelId'
      | 'model'
      | 'promptFormat'
      | 'brief'
      | 'design'
      | 'templateSelections'
      | 'promptDesignRevision'
    >
  >;
