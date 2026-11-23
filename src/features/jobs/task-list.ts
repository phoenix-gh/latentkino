import type { StudioDb } from '../../storage/database';
import type {
  Asset,
  GenerationTaskSummary,
  JobStatus,
  Project,
  Provider,
  Segment,
  Video,
} from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';

interface TaskRecord {
  id: string;
  projectId: string;
  assetId: string | null;
  status: JobStatus;
  followUpStoppedAt: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}

interface JobTaskRecord extends TaskRecord {
  preparationDetail: string | null;
  segmentId: string | null;
  videoId: string | null;
  remotePromptId: string | null;
  toolKind: string | null;
  description: string | null;
  workflowName: string | null;
  workflowOutputType: string | null;
  executionServiceName: string | null;
  videoApiProviderId: string | null;
  videoApiProviderName: string | null;
  videoApiModel: string | null;
  videoApiModelName: string | null;
  imageApiProviderId: string | null;
  imageApiProviderName: string | null;
  imageApiModel: string | null;
  imageApiModelName: string | null;
}

interface ImageTaskRecord extends TaskRecord {
  source: string;
  jobId: string | null;
  name: string | null;
  providerId: string | null;
  modelId: string | null;
  model: string | null;
}

type TaskCandidate =
  { source: 'job'; record: JobTaskRecord } | { source: 'image-creation'; record: ImageTaskRecord };

const TASK_FIELDS = {
  id: 'id',
  projectId: 'projectId',
  assetId: 'assetId',
  status: 'status',
  followUpStoppedAt: 'followUpStoppedAt',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  error: 'error',
} as const;

const JOB_FIELDS = {
  preparationDetail: 'preparationDetail',
  ...TASK_FIELDS,
  segmentId: 'segmentId',
  videoId: 'videoId',
  remotePromptId: 'remotePromptId',
  toolKind: 'snapshot.tool.kind',
  description: 'snapshot.description',
  workflowName: 'snapshot.workflow.name',
  workflowOutputType: 'snapshot.workflow.outputType',
  executionServiceName: 'snapshot.execution.serviceName',
  videoApiProviderId: 'snapshot.videoApi.providerId',
  videoApiProviderName: 'snapshot.videoApi.providerName',
  videoApiModel: 'snapshot.videoApi.model',
  videoApiModelName: 'snapshot.videoApi.modelName',
  imageApiProviderId: 'snapshot.imageApi.providerId',
  imageApiProviderName: 'snapshot.imageApi.providerName',
  imageApiModel: 'snapshot.imageApi.model',
  imageApiModelName: 'snapshot.imageApi.modelName',
} as const;

const IMAGE_FIELDS = {
  ...TASK_FIELDS,
  source: 'source',
  jobId: 'jobId',
  name: 'name',
  providerId: 'providerId',
  modelId: 'modelId',
  model: 'model',
} as const;

/** 全局任务先合并轻量元数据再分页；仅为当前页读取名称，历史快照不进入摘要读取链。 */
export function listGenerationTasks(
  db: StudioDb,
  input?: { scope?: 'active' | 'all'; offset?: number; limit?: number },
): { items: GenerationTaskSummary[]; total: number } {
  const offset = Math.max(0, Math.trunc(input?.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Math.trunc(input?.limit ?? 50)));
  const creations = db.listProjection<ImageTaskRecord>('image_creation', IMAGE_FIELDS);
  const creationsByJob = new Map(
    creations.filter((creation) => creation.jobId).map((creation) => [creation.jobId, creation]),
  );
  const jobs = db.listProjection<JobTaskRecord>('job', JOB_FIELDS);
  const candidates: TaskCandidate[] = [
    ...jobs.map((record) => ({ source: 'job' as const, record })),
    ...creations
      .filter((creation) => creation.source === 'openai' && !creation.jobId)
      .map((record) => ({ source: 'image-creation' as const, record })),
  ];
  const tasks = candidates
    .filter(
      ({ record }) =>
        input?.scope !== 'active' ||
        isJobFollowUpActive({
          status: record.status,
          followUpStoppedAt: record.followUpStoppedAt ?? undefined,
        }),
    )
    .sort(
      (left, right) =>
        right.record.createdAt.localeCompare(left.record.createdAt) ||
        right.record.id.localeCompare(left.record.id),
    );
  const relatedRecords = new Map<string, unknown>();

  function getRelated<T>(kind: string, id: string | null): T | undefined {
    if (!id) return undefined;
    const key = `${kind}:${id}`;
    if (!relatedRecords.has(key)) relatedRecords.set(key, db.get<T>(kind, id)?.data);
    return relatedRecords.get(key) as T | undefined;
  }

  const items = tasks.slice(offset, offset + limit).map((candidate): GenerationTaskSummary => {
    const record = candidate.record;
    const project = getRelated<Project>('project', record.projectId);
    const asset = getRelated<Asset>('asset', record.assetId);
    const common = {
      id: record.id,
      source: candidate.source,
      status: record.status,
      followUpStoppedAt: record.followUpStoppedAt ?? undefined,
      projectId: record.projectId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      error: record.error ?? undefined,
    };
    if (candidate.source === 'image-creation') {
      const creation = candidate.record;
      const video = getRelated<Video>('video', asset?.videoId ?? null);
      const provider = getRelated<Provider>('provider', creation.providerId);
      const model = provider?.models.find((candidate) => candidate.id === creation.modelId);
      return {
        ...common,
        mediaType: 'image',
        projectName: project?.name || '已删除项目',
        targetName: creation.name || asset?.name || '图片创作',
        videoName: video?.title,
        modelName: model?.name || model?.model || creation.model || '图片模型',
        serviceName: provider?.name || '图片 API',
      };
    }

    const job = candidate.record;
    const segment = getRelated<Segment>('segment', job.segmentId);
    const video = getRelated<Video>('video', job.videoId);
    const creation = creationsByJob.get(job.id);
    const isTool = job.toolKind !== null;
    // 必填标量用于识别接口快照，避免读取完整接口配置；也兼容只有模型名称的历史摘要。
    const hasVideoApi = [
      job.videoApiProviderId,
      job.videoApiProviderName,
      job.videoApiModel,
      job.videoApiModelName,
    ].some((value) => value !== null);
    const hasImageApi = [
      job.imageApiProviderId,
      job.imageApiProviderName,
      job.imageApiModel,
      job.imageApiModelName,
    ].some((value) => value !== null);
    return {
      ...common,
      mediaType:
        hasVideoApi || job.workflowOutputType === 'video'
          ? 'video'
          : job.workflowOutputType === 'audio'
            ? 'audio'
            : 'image',
      projectName: isTool ? '工具箱' : project?.name || '已删除项目',
      targetName:
        (isTool ? job.description : undefined) ||
        creation?.name ||
        asset?.name ||
        segment?.title ||
        video?.title ||
        job.workflowName ||
        job.description ||
        '生成任务',
      videoName: video?.title,
      modelName:
        job.videoApiModelName ||
        job.videoApiModel ||
        job.imageApiModelName ||
        job.imageApiModel ||
        job.workflowName ||
        '生成任务',
      serviceName:
        job.executionServiceName ||
        job.videoApiProviderName ||
        job.imageApiProviderName ||
        (hasVideoApi ? '视频 API' : hasImageApi ? '图片 API' : 'ComfyUI'),
      remotePromptId: job.remotePromptId ?? undefined,
      preparationDetail: job.preparationDetail ?? undefined,
    };
  });
  return { items, total: tasks.length };
}
