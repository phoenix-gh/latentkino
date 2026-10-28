/**
 * 视频模型的提示词写法（模型适配，ADR-0003）。
 *
 * 写法来自 src/prompts/builtin/adapters 下的内置文件，可被自定义覆盖；用哪种写法跟随工作流：
 * 工作流设置中指定时使用指定的写法，未指定时按节点类型识别，其余使用“通用视频”。
 */
import { assert, type Mode, type Workflow } from '../../shared/domain';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import { BUILTIN_FILES } from './builtin-content';
import { builtinAdapters } from './adapter-catalog';

export interface AdapterOption {
  id: string;
  name: string;
  description: string;
  modes: Mode[];
}

export function adapterOptions(): AdapterOption[] {
  return builtinAdapters().map(({ id, name, description, modes }) => ({
    id,
    name,
    description,
    modes,
  }));
}

/** 按工作流节点识别的写法；目前只识别 MiniMax H3 系列节点。 */
function detectAdapterId(workflow: Pick<Workflow, 'template'>): string | undefined {
  const classTypes = Object.values(workflow.template ?? {}).map((node) => node.class_type ?? '');
  if (classTypes.some((classType) => /minimax/i.test(classType) && /h3/i.test(classType)))
    return BUILTIN_ADAPTER_IDS.h3;
}

/** 工作流使用的写法：指定 → 按节点识别 → 通用视频。没有工作流时使用通用视频。 */
export function workflowAdapterId(workflow?: Pick<Workflow, 'template' | 'promptAdapterId'>) {
  const known = new Set(builtinAdapters().map((adapter) => adapter.id));
  if (workflow?.promptAdapterId && known.has(workflow.promptAdapterId))
    return workflow.promptAdapterId;
  return (workflow && detectAdapterId(workflow)) ?? BUILTIN_ADAPTER_IDS.genericVideo;
}

function adapterDirectory(adapterId: string) {
  const definition = BUILTIN_FILES.find(
    (file) => file.path.endsWith('/_adapter.md') && file.meta.id === adapterId,
  );
  assert(definition, 'ADAPTER_NOT_FOUND', '找不到所选的提示词写法。');
  return definition.path.slice(0, -'_adapter.md'.length);
}

/** 写法中某个生成方式的改写模板文件：有单独文件时用它，否则用通用的 rewrite.md。 */
export function adapterTemplatePath(adapterId: string, mode: Mode): string {
  const adapter = builtinAdapters().find((item) => item.id === adapterId);
  assert(adapter, 'ADAPTER_NOT_FOUND', '找不到所选的提示词写法。');
  assert(
    adapter.modes.includes(mode),
    'ADAPTER_INCOMPATIBLE',
    `「${adapter.name}」写法不支持 ${mode}，请在工作流设置中更换提示词写法。`,
  );
  const directory = adapterDirectory(adapterId);
  const own = `${directory}${mode}.md`;
  return BUILTIN_FILES.some((file) => file.path === own) ? own : `${directory}rewrite.md`;
}

export function adapterName(adapterId: string) {
  return builtinAdapters().find((adapter) => adapter.id === adapterId)?.name ?? adapterId;
}
