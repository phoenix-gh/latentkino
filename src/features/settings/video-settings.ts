import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Video,
  type Project,
  type Workflow,
  type Provider,
  type VideoGenerationSettings,
  type VideoGenerationTarget,
  type Mode,
} from '../../shared/domain';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
import { resolveVideoTarget } from '../../shared/video-generation';
export function generationDefaults(db: StudioDb): VideoGenerationSettings {
  return (
    db.get<{ value: VideoGenerationSettings }>('preference', 'generation-defaults')?.data.value ??
    {}
  );
}
export function resolveStoredVideoSettings(
  db: StudioDb,
  video: Video,
  project: Project,
  override?: string | VideoGenerationTarget,
  mode?: Mode,
) {
  return resolveVideoGenerationSettings(
    video,
    project,
    {
      workflows: db.list<Workflow>('workflow'),
      providers: db.list<Provider>('provider'),
      generationDefaults: generationDefaults(db),
    },
    override,
    mode,
  );
}

export function validateVideoGenerationTarget(
  db: StudioDb,
  input?: VideoGenerationTarget,
  mode?: Mode,
): VideoGenerationTarget | undefined {
  if (input === undefined) return undefined;
  assert(input && typeof input === 'object', 'INVALID_VIDEO_TARGET', '请选择有效的视频生成方案。');
  let target: VideoGenerationTarget;
  if (input.source === 'workflow') {
    assert(
      typeof input.workflowId === 'string' && input.workflowId,
      'WORKFLOW_NOT_CONFIGURED',
      '请选择视频工作流。',
    );
    target = { source: 'workflow', workflowId: input.workflowId };
  } else {
    assert(input.source === 'openai', 'INVALID_VIDEO_TARGET', '请选择视频模型或 ComfyUI 工作流。');
    assert(
      input.modelRef &&
        typeof input.modelRef.providerId === 'string' &&
        input.modelRef.providerId &&
        typeof input.modelRef.modelId === 'string' &&
        input.modelRef.modelId,
      'VIDEO_MODEL_UNAVAILABLE',
      '请选择视频模型。',
    );
    target = {
      source: 'openai',
      modelRef: { providerId: input.modelRef.providerId, modelId: input.modelRef.modelId },
    };
  }
  const resolved = resolveVideoTarget(
    { workflows: db.list<Workflow>('workflow'), providers: db.list<Provider>('provider') },
    target,
  );
  assert(
    resolved,
    target.source === 'workflow' ? 'WORKFLOW_NOT_CONFIGURED' : 'VIDEO_MODEL_UNAVAILABLE',
    '所选视频生成方案不可用，请重新选择。',
  );
  assert(!mode || resolved.modes.includes(mode), 'MODE_MISMATCH', '所选方案不支持对应生成方式。');
  return target;
}

export function validateGenerationSettings(db: StudioDb, value: VideoGenerationSettings) {
  if (value.videoWorkflowId) {
    const workflow = db.require<Workflow>('workflow', value.videoWorkflowId);
    assert(
      workflow.enabled && workflow.outputType === 'video',
      'WORKFLOW_NOT_CONFIGURED',
      '请选择可用的视频工作流。',
    );
  }
  const videoWorkflowIdsByMode: Partial<Record<Mode, string>> = {};
  for (const [mode, workflowId] of Object.entries(value.videoWorkflowIdsByMode ?? {})) {
    assert(['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'].includes(mode), 'MODE_REQUIRED');
    if (!workflowId) continue;
    const workflow = db.require<Workflow>('workflow', workflowId);
    assert(
      workflow.enabled && workflow.outputType === 'video' && workflow.modes.includes(mode as Mode),
      'MODE_MISMATCH',
      '请选择支持对应生成方式的视频工作流。',
    );
    videoWorkflowIdsByMode[mode as Mode] = workflowId;
  }
  const videoGeneration = validateVideoGenerationTarget(db, value.videoGeneration);
  const videoGenerationByMode: Partial<Record<Mode, VideoGenerationTarget>> = {};
  assert(
    value.videoGenerationByMode === undefined ||
      (value.videoGenerationByMode &&
        typeof value.videoGenerationByMode === 'object' &&
        !Array.isArray(value.videoGenerationByMode)),
    'INVALID_VIDEO_TARGET',
    '生成方式的默认配置无效。',
  );
  for (const [mode, target] of Object.entries(value.videoGenerationByMode ?? {})) {
    assert(['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference'].includes(mode), 'MODE_REQUIRED');
    const validated = validateVideoGenerationTarget(db, target, mode as Mode);
    if (validated) videoGenerationByMode[mode as Mode] = validated;
  }
  return {
    videoGeneration,
    videoGenerationByMode: Object.keys(videoGenerationByMode).length
      ? videoGenerationByMode
      : undefined,
    videoWorkflowId: value.videoWorkflowId || undefined,
    videoWorkflowIdsByMode: Object.keys(videoWorkflowIdsByMode).length
      ? videoWorkflowIdsByMode
      : undefined,
  };
}
