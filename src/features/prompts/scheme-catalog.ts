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

export interface BuiltinScheme {
  id: string;
  name: string;
  description: string;
  /** 方案目录，相对 src/prompts/builtin，如 schemes/general。 */
  directory: string;
  bundle: PromptBundle;
}

export const GENERAL_SCHEME_ID = 'builtin:scheme:general';

function loadBuiltinSchemes(): BuiltinScheme[] {
  return BUILTIN_FILES.filter(
    (file) => file.path.startsWith('schemes/') && file.path.endsWith('/_scheme.md'),
  ).map((definition) => {
    const directory = definition.path.slice(0, -'/_scheme.md'.length);
    const operations: PromptBundle['operations'] = {};
    // 资产模板（带 template 元信息）由资产模板库管理，不进入视频副本。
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
    };
  });
}

export function builtinSchemes(): BuiltinScheme[] {
  return loadBuiltinSchemes();
}

/** 方案编号对应的内置目录；用户另存的方案没有目录。 */
export function builtinSchemeDirectory(schemeId: string | undefined): string | undefined {
  return builtinSchemes().find((scheme) => scheme.id === schemeId)?.directory;
}
