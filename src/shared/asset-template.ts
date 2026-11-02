import type { Entity } from './domain';

export const ASSET_TEMPLATE_TYPES = ['character', 'scene', 'prop'] as const;
export const ASSET_TEMPLATE_STAGES = ['design', 'imagePrompt'] as const;
export type AssetTemplateAssetType = (typeof ASSET_TEMPLATE_TYPES)[number];
export type AssetTemplateStage = (typeof ASSET_TEMPLATE_STAGES)[number];
/** 构图选择“无”：不加任何构图要求，由用户在画面描述里自己写构图（ADR-0005）。 */
export const NO_COMPOSITION = 'none';
export type AssetTemplateSelection = Partial<Record<AssetTemplateStage, string>> & {
  /** 构图编号；不填用方案默认，NO_COMPOSITION 为无。 */
  composition?: string;
};
export type AssetPromptFormat = 'legacy-body' | 'complete';

export const ASSET_TEMPLATE_TYPE_LABELS: Record<AssetTemplateAssetType, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
};

export const ASSET_TEMPLATE_STAGE_LABELS: Record<AssetTemplateStage, string> = {
  design: '美术设计',
  imagePrompt: '图片提示词',
};

/**
 * 素材图片提示词环节（asset:<类型>:imagePrompt）只按模板组装，整段直接发给图片模型，
 * 所以模板只有一段正文，没有“系统提示词 / 任务提示词”之分。
 */
export function isImagePromptOperation(operation: string): boolean {
  const [family, assetType, stage] = operation.split(':');
  return (
    family === 'asset' &&
    (ASSET_TEMPLATE_TYPES as readonly string[]).includes(assetType) &&
    stage === 'imagePrompt' &&
    operation.split(':').length === 3
  );
}

/** 仅用于编辑器判断提示词是否仍对应当前设定，不作为资产身份或安全校验。 */
export function assetDesignSignature(design: string | undefined): string {
  let fingerprint = 2166136261;
  for (const character of design ?? '') {
    fingerprint = Math.imul(fingerprint ^ character.charCodeAt(0), 16777619);
  }
  return (fingerprint >>> 0).toString(36);
}

export interface AssetAuthoringRecord extends Entity {
  assetId: string;
  projectId: string;
  stage: AssetTemplateStage;
  /** 使用的内置模板文件路径（ADR-0003）；旧记录为模板版本编号 templateVersionId。 */
  templatePath?: string;
  templateVersionId?: string;
  previousText: string;
  generatedText: string;
  assetRevision: number;
}
