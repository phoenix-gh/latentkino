/**
 * 内置创作方案，来自 src/prompts/builtin/schemes/<方案> 下的 Markdown 文件。
 * 一个方案同时覆盖分镜制作与持续镜头的全部创作环节；翻译模板来自 tools/translate.md。
 */
import {
  BUILTIN_FILES,
  builtinOperationTemplate,
  filesIn,
  metaText,
  requireTemplate,
} from './builtin-content';
import { getOperation } from './operations';
import type { PromptBundle } from './preset-types';
import { ASSET_TEMPLATE_TYPES, type AssetTemplateAssetType } from '../../shared/asset-template';

export interface BuiltinScheme {
  id: string;
  name: string;
  description: string;
  /** 方案目录，相对 src/prompts/builtin，如 schemes/general。 */
  directory: string;
  bundle: PromptBundle;
  /** 各素材类型的默认构图编号，来自 _scheme.md 的 characterComposition 等元信息（ADR-0005）。 */
  defaultCompositions: Partial<Record<AssetTemplateAssetType, string>>;
}

function defaultCompositions(meta: Record<string, string | string[]>) {
  const defaults: Partial<Record<AssetTemplateAssetType, string>> = {};
  for (const assetType of ASSET_TEMPLATE_TYPES) {
    const value = meta[`${assetType}Composition`];
    if (typeof value === 'string' && value) defaults[assetType] = value;
  }
  return defaults;
}

export const GENERAL_SCHEME_ID = 'builtin:scheme:general';

function loadBuiltinSchemes(): BuiltinScheme[] {
  return BUILTIN_FILES.filter(
    (file) => file.path.startsWith('schemes/') && file.path.endsWith('/_scheme.md'),
  ).map((definition) => {
    const directory = definition.path.slice(0, -'/_scheme.md'.length);
    const operations: PromptBundle['operations'] = {};
    // 资产模板（带 template 元信息）按资产类型单独取用，见 scheme-templates。
    for (const file of filesIn(directory)) {
      if (!file.template || file.meta.template) continue;
      const operation = metaText(file, 'operation');
      if (getOperation(operation))
        operations[operation as keyof PromptBundle['operations']] = requireTemplate(file);
    }
    operations.translate = builtinOperationTemplate('tools', 'translate');
    return {
      id: metaText(definition, 'id'),
      name: metaText(definition, 'name'),
      description: metaText(definition, 'description'),
      directory,
      bundle: { schemaVersion: 1, operations },
      defaultCompositions: defaultCompositions(definition.meta),
    };
  });
}

export function builtinSchemes(): BuiltinScheme[] {
  return loadBuiltinSchemes();
}
