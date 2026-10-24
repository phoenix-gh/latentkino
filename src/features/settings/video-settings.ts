import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Video,
  type Project,
  type Workflow,
  type VideoGenerationSettings,
} from '../../shared/domain';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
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
  override?: string,
) {
  return resolveVideoGenerationSettings(
    video,
    project,
    { workflows: db.list<Workflow>('workflow'), generationDefaults: generationDefaults(db) },
    override,
  );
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
  assert(
    !value.promptProfileId || ['h3', 'generic-video'].includes(value.promptProfileId),
    'PROFILE_NOT_FOUND',
    '请选择有效的视频提示词规范。',
  );
  return {
    videoWorkflowId: value.videoWorkflowId || undefined,
    promptProfileId: value.promptProfileId || undefined,
  };
}
