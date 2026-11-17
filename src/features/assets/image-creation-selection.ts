import type { Asset, Project, Settings } from '../../shared/domain';
import { assetSummary } from '../../shared/asset-content';
import {
  imageModelChoices,
  resolveApiImageSize,
  selectImageGenerationTarget,
  WORKFLOW_IMAGE_SIZES,
} from '../../shared/image-generation';

export { WORKFLOW_IMAGE_SIZES };
export const LEGACY_API_IMAGE_SIZES = [
  '1024x1024',
  '1536x864',
  '864x1536',
  '1536x1024',
  '1024x1536',
  'auto',
];

export interface ImageCreationDraft {
  source?: 'workflow' | 'openai';
  workflowId?: string;
  providerId?: string;
  modelId?: string;
  model?: string;
  manualApi?: boolean;
  name?: string;
  type?: Asset['type'];
  brief?: string;
  design?: string;
  finalPrompt?: string;
  templateSelections?: Asset['templateSelections'];
  referenceImages?: import('../../shared/domain').ReferenceImage[];
  creationIds?: string[];
  size?: string;
}

/** 画面描述与完整提示词分别恢复；已存在素材以数据库最近编辑内容为准。 */
export function resolveInitialImageContent(
  draft: ImageCreationDraft,
  asset?: Pick<
    Asset,
    'type' | 'brief' | 'description' | 'design' | 'prompt' | 'templateSelections'
  >,
) {
  if (asset)
    return {
      brief: assetSummary(asset),
      design: asset.design ?? '',
      finalPrompt: asset.prompt,
      templateSelections: asset.templateSelections,
    };
  return {
    brief: draft.brief ?? '',
    design: draft.design ?? '',
    finalPrompt: draft.finalPrompt ?? '',
    templateSelections: draft.templateSelections,
  };
}

export function resolveInitialImageConnection(
  project: Pick<Project, 'imageGeneration' | 'imageWorkflowId' | 'defaultSpec'>,
  settings: Pick<Settings, 'providers' | 'workflows' | 'imageGenerationDefaults'>,
  draft: ImageCreationDraft,
  allowManual = true,
) {
  const target = selectImageGenerationTarget(project, settings);
  const choices = imageModelChoices(settings);
  const draftChoice = choices.find(
    (choice) =>
      choice.provider.id === draft.providerId &&
      (draft.modelId ? choice.model.id === draft.modelId : choice.model.model === draft.model),
  );
  const defaultChoice =
    target?.source === 'openai'
      ? choices.find(
          (choice) =>
            choice.provider.id === target.modelRef.providerId &&
            choice.model.id === target.modelRef.modelId,
        )
      : choices[0];
  // 配置模型草稿的标识必须保持固定；失效时要求重新选择，不能换成其他付费模型或手填模式。
  const configuredDraft = !!draft.modelId && draft.manualApi !== true;
  const choice = configuredDraft ? draftChoice : (draftChoice ?? defaultChoice);
  const legacyDraft = !draft.modelId && !!draft.providerId && !!draft.model && !draftChoice;
  const requestedManual = configuredDraft
    ? false
    : (draft.manualApi ?? (legacyDraft || (!choices.length && target?.source !== 'openai')));
  const source = draft.source ?? target?.source ?? 'workflow';
  const manualApi = requestedManual && allowManual;
  const blockedManual = requestedManual && !allowManual && source === 'openai';
  const requestedSize =
    draft.size ?? (source === 'openai' && target?.source === 'openai' ? target.size : undefined);
  let size = requestedSize ?? '1024x1024';
  if (source === 'openai' && !manualApi && choice) {
    size = requestedSize ?? resolveApiImageSize(choice.model, project.defaultSpec);
  }
  return {
    source,
    workflowId:
      draft.workflowId ??
      (target?.source === 'workflow' ? target.workflowId : project.imageWorkflowId) ??
      settings.workflows.find((workflow) => workflow.enabled && workflow.outputType === 'image')
        ?.id ??
      '',
    providerId:
      manualApi || blockedManual
        ? (draft.providerId ?? settings.providers.find((provider) => provider.enabled)?.id ?? '')
        : configuredDraft
          ? (draft.providerId ?? '')
          : (choice?.provider.id ??
            (target?.source === 'openai' ? target.modelRef.providerId : '')),
    modelId:
      manualApi || blockedManual
        ? ''
        : configuredDraft
          ? draft.modelId!
          : (choice?.model.id ?? (target?.source === 'openai' ? target.modelRef.modelId : '')),
    model:
      manualApi || blockedManual ? (draft.model ?? 'gpt-image-1.5') : (choice?.model.model ?? ''),
    manualApi,
    size,
  };
}
