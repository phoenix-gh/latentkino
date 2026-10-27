import type { VideoGenerationSettings, Settings } from './domain';
export const SETTING_SOURCES = { video: '当前视频', project: '项目集设置', global: '全局默认' };
export function resolveVideoGenerationSettings(
  video: VideoGenerationSettings,
  project: VideoGenerationSettings,
  settings: Pick<Settings, 'workflows' | 'generationDefaults'>,
  overrideWorkflowId?: string,
) {
  const defaults = settings.generationDefaults ?? {},
    workflowId =
      overrideWorkflowId ||
      video.videoWorkflowId ||
      project.videoWorkflowId ||
      defaults.videoWorkflowId;
  const workflow = settings.workflows.find((w) => w.id === workflowId),
    workflowSource = video.videoWorkflowId
      ? 'video'
      : project.videoWorkflowId
        ? 'project'
        : 'global';
  return {
    workflowId,
    workflow,
    workflowSource,
  } as const;
}
