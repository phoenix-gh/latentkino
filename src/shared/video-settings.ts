import type { Mode, VideoGenerationSettings, Settings, VideoGenerationTarget } from './domain';
import { resolveVideoTarget, videoModelChoices } from './video-generation';

export const SETTING_SOURCES = { video: '当前视频', project: '项目集设置', global: '全局默认' };

function configuredTarget(
  value: VideoGenerationSettings,
  mode?: Mode,
): VideoGenerationTarget | undefined {
  if (mode) {
    const explicit = value.videoGenerationByMode?.[mode];
    if (explicit) return explicit;
    const workflowId = value.videoWorkflowIdsByMode?.[mode];
    if (workflowId) return { source: 'workflow', workflowId };
  }
  return (
    value.videoGeneration ??
    (value.videoWorkflowId ? { source: 'workflow', workflowId: value.videoWorkflowId } : undefined)
  );
}

/** 只决定继承顺序，不用其他可用模型替换失效的显式绑定。 */
export function resolveVideoGenerationSettings(
  video: VideoGenerationSettings,
  project: VideoGenerationSettings,
  settings: Pick<Settings, 'workflows' | 'generationDefaults'> &
    Partial<Pick<Settings, 'providers'>>,
  override?: string | VideoGenerationTarget,
  mode?: Mode,
) {
  const videoTarget = configuredTarget(video, mode);
  const projectTarget = configuredTarget(project, mode);
  const defaultTarget = configuredTarget(settings.generationDefaults ?? {}, mode);
  const overrideTarget =
    typeof override === 'string'
      ? override
        ? { source: 'workflow' as const, workflowId: override }
        : undefined
      : override;
  const target = overrideTarget ?? videoTarget ?? projectTarget ?? defaultTarget;
  const workflowId = target?.source === 'workflow' ? target.workflowId : undefined;
  const workflow = settings.workflows.find((candidate) => candidate.id === workflowId);
  const workflowSource = videoTarget ? 'video' : projectTarget ? 'project' : 'global';
  return {
    target,
    workflowId,
    workflow,
    workflowSource,
    resolvedTarget: resolveVideoTarget(settings, target),
  } as const;
}

/** 生成入口沿用兼容预选；目标已移除时保留待重选，不静默替换失效绑定。 */
export function resolveSelectableVideoGenerationTarget(
  video: VideoGenerationSettings,
  project: VideoGenerationSettings,
  settings: Pick<Settings, 'workflows' | 'generationDefaults'> &
    Partial<Pick<Settings, 'providers'>>,
  override?: VideoGenerationTarget,
  mode?: Mode,
) {
  const resolved = resolveVideoGenerationSettings(video, project, settings, override, mode);
  if (resolved.target) {
    if (!resolved.resolvedTarget) return undefined;
    if (!mode || resolved.resolvedTarget.modes.includes(mode)) return resolved.resolvedTarget;
  }
  const workflow = settings.workflows.find(
    (candidate) =>
      candidate.enabled &&
      candidate.outputType === 'video' &&
      (!mode || candidate.modes.includes(mode)),
  );
  if (workflow)
    return resolveVideoTarget(settings, { source: 'workflow', workflowId: workflow.id });
  for (const { provider, model } of videoModelChoices({ providers: settings.providers ?? [] })) {
    const target = resolveVideoTarget(settings, {
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: model.id },
    });
    if (target && (!mode || target.modes.includes(mode))) return target;
  }
  return undefined;
}
