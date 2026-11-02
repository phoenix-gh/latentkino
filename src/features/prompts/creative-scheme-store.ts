import type { Entity } from '../../shared/domain';
import type { PromptPairTemplate } from './operations';
import type { AssetTemplateOption } from './scheme-templates';
import type { AssetTemplateAssetType } from '../../shared/asset-template';

/** 用户方案保存独立快照，模板目录与来源方案相同。 */
export interface CreativeScheme extends Entity {
  name: string;
  description: string;
  operations: Record<string, string>;
  assets: AssetTemplateOption[];
  defaults: Record<string, PromptPairTemplate>;
  /** 另存时复制来源方案各类型的默认构图；旧记录没有时按“通用”方案（ADR-0005）。 */
  compositions?: Partial<Record<AssetTemplateAssetType, string>>;
}

export const CREATIVE_SCHEME_KIND = 'creative_scheme';
const PREFIX = 'custom-schemes/';

export function customTemplatePath(schemeId: string, sourcePath: string) {
  return `${PREFIX}${schemeId}/${sourceTemplatePath(sourcePath)}`;
}

export function sourceTemplatePath(path: string) {
  return parseCustomTemplatePath(path)?.sourcePath ?? path;
}

export function parseCustomTemplatePath(path: string) {
  if (!path.startsWith(PREFIX)) return;
  const remainder = path.slice(PREFIX.length);
  const separator = remainder.indexOf('/');
  if (separator < 1) return;
  return { schemeId: remainder.slice(0, separator), sourcePath: remainder.slice(separator + 1) };
}
