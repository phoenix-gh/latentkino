import type { AssetTemplateStage } from '../../shared/asset-template';
import { ASSET_STAGE_OUTPUT_CONTRACTS, OPERATIONS } from './operations';

/**
 * 资产模板的变量与输出约定。模板文字来自各创作方案目录中带 template 元信息的内置文件
 * （如 asset-character-design.md），按方案读取见 scheme-templates 的 schemeAssetTemplates。
 */

/** 资产各环节共用同一份变量清单，数据来自 operations/registry。 */
export const ASSET_TEMPLATE_VARIABLES = OPERATIONS['asset:character:design'].variables;

export const assetStageOutputRequirements = (stage: AssetTemplateStage) =>
  ASSET_STAGE_OUTPUT_CONTRACTS[stage];
