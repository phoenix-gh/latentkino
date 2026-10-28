/**
 * 内置模型适配器，来自 src/prompts/builtin/adapters 下的 Markdown 文件：
 * 每个适配器一个目录，_adapter.md 写名称、说明与支持的生成类型；
 * rewrite.md 是所有类型共用的改写模板，<类型>.md（如 T2VA.md）为单个类型单独指定。
 * 内置文件只读，用户修改保存为自定义覆盖（见 overrides）。
 */
import { assert, type Mode } from '../../shared/domain';
import { GENERATION_MODES } from '../../shared/generation-modes';
import type { AdapterOutputType, AdapterRewrites } from '../../shared/prompt-adapter';
import { BUILTIN_FILES, metaList, metaText, requireTemplate } from './builtin-content';

export interface BuiltinAdapter {
  id: string;
  name: string;
  description: string;
  outputType: AdapterOutputType;
  modes: Mode[];
  rewrites: AdapterRewrites;
}

const ALL_MODES = GENERATION_MODES.map(([mode]) => mode);
const ADAPTERS_DIRECTORY = 'adapters/';

function loadBuiltinAdapters(): BuiltinAdapter[] {
  const definitions = BUILTIN_FILES.filter(
    (file) => file.path.startsWith(ADAPTERS_DIRECTORY) && file.path.endsWith('/_adapter.md'),
  );
  return definitions.map((definition) => {
    const directory = definition.path.slice(0, -'_adapter.md'.length);
    const modes = metaList(definition, 'modes') as Mode[];
    assert(
      modes.length > 0 && modes.every((mode) => ALL_MODES.includes(mode)),
      'INVALID_BUILTIN',
      `${definition.path}：modes 需列出支持的生成类型，如 [T2VA, I2VA]。`,
    );
    const files = BUILTIN_FILES.filter(
      (file) => file.path.startsWith(directory) && file !== definition,
    );
    const shared = files.find((file) => file.path === directory + 'rewrite.md');
    const rewrites: BuiltinAdapter['rewrites'] = {};
    for (const mode of modes) {
      const own = files.find((file) => file.path === `${directory}${mode}.md`);
      const source = own ?? shared;
      assert(source, 'INVALID_BUILTIN', `${directory}：缺少 ${mode}.md 或 rewrite.md。`);
      rewrites[mode] = requireTemplate(source);
    }
    return {
      id: metaText(definition, 'id'),
      name: metaText(definition, 'name'),
      description: metaText(definition, 'description'),
      outputType: 'video',
      modes,
      rewrites,
    };
  });
}

export function builtinAdapters(): BuiltinAdapter[] {
  return loadBuiltinAdapters();
}
