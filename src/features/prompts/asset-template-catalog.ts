import {
  ASSET_TEMPLATE_STAGES,
  ASSET_TEMPLATE_TYPES,
  type AssetTemplateAssetType,
  type AssetTemplateStage,
} from '../../shared/asset-template';
import { assert } from '../../shared/domain';
import { ASSET_STAGE_OUTPUT_CONTRACTS, OPERATIONS } from './operations';
import { BUILTIN_FILES, metaText, requireTemplate } from './builtin-content';

/** 资产各环节共用同一份变量清单，数据来自 operations/registry。 */
export const ASSET_TEMPLATE_VARIABLES = OPERATIONS['asset:character:design'].variables;

export const assetStageOutputRequirements = (stage: AssetTemplateStage) =>
  ASSET_STAGE_OUTPUT_CONTRACTS[stage];

type BuiltinAssetTemplate = {
  id: string;
  name: string;
  description: string;
  assetType: AssetTemplateAssetType;
  stage: AssetTemplateStage;
  systemPrompt: string;
  taskPrompt: string;
  /** 所属创作方案目录（相对 src/prompts/builtin），资产未单独选择模板时按方案取用。 */
  schemeDirectory: string;
};

/**
 * 内置资产模板来自各创作方案目录中带 template 元信息的文件（如 asset-character-design.md）。
 * 排序：先按资产类型与环节列出基础模板，再列出展示方式变体（如角色全身、头像），保持界面顺序稳定。
 */
function loadBuiltinAssetTemplates(): BuiltinAssetTemplate[] {
  const templates = BUILTIN_FILES.filter(
    (file) => file.path.startsWith('schemes/') && file.meta.template,
  ).map((file) => {
    const operation = metaText(file, 'operation');
    const [, type, stageName] = operation.split(':');
    assert(
      ASSET_TEMPLATE_TYPES.includes(type as AssetTemplateAssetType) &&
        ASSET_TEMPLATE_STAGES.includes(stageName as AssetTemplateStage),
      'INVALID_BUILTIN',
      `${file.path}：operation 需写成 asset:<character|scene|prop>:<design|imagePrompt>。`,
    );
    return {
      id: metaText(file, 'template'),
      name: metaText(file, 'name'),
      description: metaText(file, 'description'),
      assetType: type as AssetTemplateAssetType,
      stage: stageName as AssetTemplateStage,
      schemeDirectory: file.path.split('/').slice(0, 2).join('/'),
      ...requireTemplate(file),
    };
  });
  const rank = (template: BuiltinAssetTemplate) => [
    template.id.split(':').length > 4 ? 1 : 0,
    ASSET_TEMPLATE_TYPES.indexOf(template.assetType),
    ASSET_TEMPLATE_STAGES.indexOf(template.stage),
  ];
  return templates.sort((first, second) => {
    const firstRank = rank(first);
    const secondRank = rank(second);
    for (let index = 0; index < firstRank.length; index++) {
      if (firstRank[index] !== secondRank[index]) return firstRank[index] - secondRank[index];
    }
    return first.id.localeCompare(second.id);
  });
}

export const BUILTIN_ASSET_TEMPLATES: BuiltinAssetTemplate[] = loadBuiltinAssetTemplates();
