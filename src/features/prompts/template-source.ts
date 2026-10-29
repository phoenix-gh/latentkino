/**
 * 模板来源规则：决定一次请求实际使用哪一份模板文字（ADR-0003）。
 * 编辑器草稿 → 自定义 → 内置文件；请求与预览都经由这里读取，避免各处各写一套优先级。
 */
import { parseCustomTemplatePath } from './creative-scheme-store';
import type { StudioDb } from '../../storage/database';
import type { PromptPairTemplate } from './operations';
import { effectiveTemplate } from './overrides';
import { schemeTemplatePath, videoTemplatePath } from './scheme-templates';

/** override：编辑器中尚未保存的草稿；custom：用户自定义；builtin：内置文件。 */
export type TemplateSource = 'override' | 'custom' | 'builtin';

export interface SelectedTemplate {
  pair: PromptPairTemplate;
  /** 内置文件路径，即模板编号。 */
  path: string;
  source: TemplateSource;
  customized: boolean;
}

export function selectTemplate(
  db: StudioDb | undefined,
  operation: string,
  videoId?: string,
  draft?: PromptPairTemplate,
): SelectedTemplate {
  const path =
    db && videoId
      ? videoTemplatePath(db, videoId, operation)
      : schemeTemplatePath(undefined, operation);
  if (draft) return { pair: draft, path, source: 'override', customized: true };
  const effective = effectiveTemplate(db, path);
  return {
    pair: effective.pair,
    path,
    source: effective.customized || parseCustomTemplatePath(path) ? 'custom' : 'builtin',
    customized: effective.customized,
  };
}
