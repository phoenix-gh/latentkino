import type { Entity } from './domain';

export const ASSET_TEMPLATE_TYPES = ['character', 'scene', 'prop'] as const;
export const ASSET_TEMPLATE_STAGES = ['design', 'imagePrompt'] as const;
export type AssetTemplateAssetType = (typeof ASSET_TEMPLATE_TYPES)[number];
export type AssetTemplateStage = (typeof ASSET_TEMPLATE_STAGES)[number];
export type AssetTemplateSelection = Partial<Record<AssetTemplateStage, string>>;
export type AssetPromptFormat = 'legacy-body' | 'complete';

export interface AssetTemplate extends Entity {
  name: string;
  description: string;
  builtin: boolean;
  assetType: AssetTemplateAssetType;
  stage: AssetTemplateStage;
  archived?: boolean;
}

export interface AssetTemplateVersion extends Entity {
  templateId: string;
  version: number;
  systemPrompt: string;
  taskPrompt: string;
}

export type AssetTemplateListItem = AssetTemplate & { versions: AssetTemplateVersion[] };

export const ASSET_TEMPLATE_TYPE_LABELS: Record<AssetTemplateAssetType, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
};

export const ASSET_TEMPLATE_STAGE_LABELS: Record<AssetTemplateStage, string> = {
  design: '美术设计',
  imagePrompt: '图片提示词',
};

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
  templateVersionId: string;
  previousText: string;
  generatedText: string;
  assetRevision: number;
}
