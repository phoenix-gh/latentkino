import type { StudioDb } from '../../storage/database';
import {
  assert,
  type ImageGenerationTarget,
  type Project,
  type Video,
  type VideoGenerationSettings,
  type Workflow,
} from '../../shared/domain';
import type { WorkflowInspection } from './inspection';

type WorkflowBindings = VideoGenerationSettings & {
  imageWorkflowId?: string;
  imageGeneration?: ImageGenerationTarget;
};

/** 只清理当前配置中的匹配引用，不接触历史任务保存的工作流快照。 */
function clearWorkflowBindings<T extends WorkflowBindings>(
  configuration: T,
  workflowId: string,
): T {
  const usesImageTarget =
    configuration.imageGeneration?.source === 'workflow' &&
    configuration.imageGeneration.workflowId === workflowId;
  const usesVideoTarget =
    configuration.videoGeneration?.source === 'workflow' &&
    configuration.videoGeneration.workflowId === workflowId;
  const videoTargetsByMode = Object.entries(configuration.videoGenerationByMode ?? {});
  const remainingVideoTargets = videoTargetsByMode.filter(
    ([, target]) => target.source !== 'workflow' || target.workflowId !== workflowId,
  );
  const workflowIdsByMode = Object.entries(configuration.videoWorkflowIdsByMode ?? {});
  const remainingWorkflowIds = workflowIdsByMode.filter(
    ([, selectedId]) => selectedId !== workflowId,
  );
  const usesVideoModeTarget = remainingVideoTargets.length !== videoTargetsByMode.length;
  const usesVideoModeWorkflow = remainingWorkflowIds.length !== workflowIdsByMode.length;
  if (
    configuration.imageWorkflowId !== workflowId &&
    configuration.videoWorkflowId !== workflowId &&
    !usesImageTarget &&
    !usesVideoTarget &&
    !usesVideoModeTarget &&
    !usesVideoModeWorkflow
  ) {
    return configuration;
  }
  return {
    ...configuration,
    imageWorkflowId:
      configuration.imageWorkflowId === workflowId ? undefined : configuration.imageWorkflowId,
    videoWorkflowId:
      configuration.videoWorkflowId === workflowId ? undefined : configuration.videoWorkflowId,
    imageGeneration: usesImageTarget ? undefined : configuration.imageGeneration,
    videoGeneration: usesVideoTarget ? undefined : configuration.videoGeneration,
    videoGenerationByMode: usesVideoModeTarget
      ? remainingVideoTargets.length
        ? Object.fromEntries(remainingVideoTargets)
        : undefined
      : configuration.videoGenerationByMode,
    videoWorkflowIdsByMode: usesVideoModeWorkflow
      ? remainingWorkflowIds.length
        ? Object.fromEntries(remainingWorkflowIds)
        : undefined
      : configuration.videoWorkflowIdsByMode,
  };
}

/** 删除配置和检查报告；历史 Job/Result 已保存独立快照，不随配置删除。 */
export function deleteWorkflowConfiguration(
  db: StudioDb,
  workflowId: string,
  expectedRevision?: number,
): Workflow {
  return db.transaction(() => {
    const workflow = db.require<Workflow>('workflow', workflowId);
    assert(
      expectedRevision === undefined || workflow.revision === expectedRevision,
      'REVISION_CONFLICT',
      '工作流已更新，请刷新后重试。',
    );
    for (const kind of ['project', 'video'] as const) {
      for (const configuration of db.list<Project | Video>(kind)) {
        const cleaned = clearWorkflowBindings(configuration, workflowId);
        if (cleaned !== configuration)
          db.put(kind, configuration.id, cleaned, configuration.revision);
      }
    }
    const generationDefaults = db.get<{ value?: VideoGenerationSettings }>(
      'preference',
      'generation-defaults',
    );
    if (generationDefaults?.data.value) {
      const cleaned = clearWorkflowBindings(generationDefaults.data.value, workflowId);
      if (cleaned !== generationDefaults.data.value) {
        db.put(
          'preference',
          generationDefaults.id,
          { ...generationDefaults.data, value: cleaned },
          generationDefaults.revision,
        );
      }
    }
    const imageDefaults = db.get<{ value?: ImageGenerationTarget }>(
      'preference',
      'image-generation-defaults',
    );
    if (
      imageDefaults?.data.value?.source === 'workflow' &&
      imageDefaults.data.value.workflowId === workflowId
    ) {
      db.put(
        'preference',
        imageDefaults.id,
        { ...imageDefaults.data, value: undefined },
        imageDefaults.revision,
      );
    }
    for (const inspection of db.list<WorkflowInspection>('workflow_inspection')) {
      if (inspection.workflowId === workflowId) {
        db.remove('workflow_inspection', inspection.id, inspection.revision);
      }
    }
    db.remove('workflow', workflowId, workflow.revision);
    return workflow;
  });
}
