/**
 * 系统内置提示词的唯一来源：src/prompts/builtin 下的 Markdown 文件（格式说明见该目录的 README.md）。
 * scripts/builtin-prompts.mjs 把这些文件生成为 files.generated.ts，构建时自动更新，开发模式下修改即重新构建。
 * 这些文件是只读默认值，用户修改保存在数据库中覆盖它们（见 overrides 与 ADR-0003）。
 */
import { assert } from '../../shared/domain';
import { isImagePromptOperation } from '../../shared/asset-template';
import { BUILTIN_PROMPT_FILES } from '../../prompts/builtin/files.generated';
import type { PromptPairTemplate } from './operations/types';

export type BuiltinMeta = Record<string, string | string[]>;

export interface BuiltinFile {
  /** 相对 src/prompts/builtin 的路径，如 schemes/general/script.md。 */
  path: string;
  meta: BuiltinMeta;
  /** 只有元信息文件（_scheme.md、_adapter.md）没有模板正文。 */
  template?: PromptPairTemplate;
  /** 构图文件（compositions/ 下）的正文是一段纯文字，不分两节（ADR-0005）。 */
  text?: string;
}

const COMPOSITION_DIRECTORY = 'compositions/';

const SYSTEM_HEADING = '## 系统提示词';
const TASK_HEADING = '## 任务提示词';
const IMAGE_HEADING = '## 图片提示词';

/** 只支持 key: value 与 key: [a, b] 两种写法，避免引入完整 YAML 解析。 */
function parseMeta(path: string, block: string): BuiltinMeta {
  const meta: BuiltinMeta = {};
  for (const line of block.split('\n')) {
    if (!line.trim()) continue;
    const separator = line.indexOf(':');
    assert(separator > 0, 'INVALID_BUILTIN', `${path}：元信息行需写成“名称: 值”：${line}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    meta[key] =
      value.startsWith('[') && value.endsWith(']')
        ? value
            .slice(1, -1)
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : value;
  }
  return meta;
}

/**
 * 文件结构：开头 --- 包围的元信息；正文可选，有正文时必须依次包含“## 系统提示词”“## 任务提示词”两节。
 * 每节内容去掉首尾空白；Windows 换行统一为 \n，避免 git 换行转换改变模板文字。
 */
export function parseBuiltinFile(path: string, raw: string): BuiltinFile {
  const text = raw.replace(/\r\n/g, '\n');
  assert(text.startsWith('---\n'), 'INVALID_BUILTIN', `${path}：文件需以 --- 开头的元信息块开始。`);
  const metaEnd = text.indexOf('\n---\n', 3);
  assert(metaEnd > 0, 'INVALID_BUILTIN', `${path}：元信息块缺少结尾的 ---。`);
  const meta = parseMeta(path, text.slice(4, metaEnd));
  const body = text.slice(metaEnd + 5);
  if (path.startsWith(COMPOSITION_DIRECTORY)) {
    assert(body.trim(), 'INVALID_BUILTIN', `${path}：构图文件需要正文。`);
    return { path, meta, text: body.trim() };
  }
  if (!body.trim()) return { path, meta };
  const lines = body.split('\n');
  const imagePrompt = isImagePromptOperation(String(meta.operation ?? ''));
  const imageLine = lines.findIndex((line) => line.trimEnd() === IMAGE_HEADING);
  if (imagePrompt) {
    // 图片提示词不经过文字模型，整段直接发给图片模型，所以只有一节；内部仍按一对模板保存。
    assert(
      imageLine >= 0 &&
        !lines.some((line) => [SYSTEM_HEADING, TASK_HEADING].includes(line.trimEnd())),
      'INVALID_BUILTIN',
      `${path}：图片提示词模板的正文只有“${IMAGE_HEADING}”一节。`,
    );
    assert(
      !lines.slice(0, imageLine).some((line) => line.trim()),
      'INVALID_BUILTIN',
      `${path}：“${IMAGE_HEADING}”之前不能有其他内容。`,
    );
    return {
      path,
      meta,
      template: {
        systemPrompt: lines
          .slice(imageLine + 1)
          .join('\n')
          .trim(),
        taskPrompt: '',
      },
    };
  }
  assert(imageLine < 0, 'INVALID_BUILTIN', `${path}：只有图片提示词模板使用“${IMAGE_HEADING}”。`);
  const systemLine = lines.findIndex((line) => line.trimEnd() === SYSTEM_HEADING);
  const taskLine = lines.findIndex((line) => line.trimEnd() === TASK_HEADING);
  assert(
    systemLine >= 0 && taskLine > systemLine,
    'INVALID_BUILTIN',
    `${path}：正文需依次包含“${SYSTEM_HEADING}”与“${TASK_HEADING}”两节。`,
  );
  assert(
    !lines.slice(0, systemLine).some((line) => line.trim()),
    'INVALID_BUILTIN',
    `${path}：“${SYSTEM_HEADING}”之前不能有其他内容。`,
  );
  return {
    path,
    meta,
    template: {
      systemPrompt: lines
        .slice(systemLine + 1, taskLine)
        .join('\n')
        .trim(),
      taskPrompt: lines
        .slice(taskLine + 1)
        .join('\n')
        .trim(),
    },
  };
}

/** 全部内置文件，按路径排序；目录下的 README.md 是给人看的说明，生成时已排除。 */
export const BUILTIN_FILES: BuiltinFile[] = Object.entries(BUILTIN_PROMPT_FILES)
  .sort(([first], [second]) => first.localeCompare(second))
  .map(([path, raw]) => parseBuiltinFile(path, raw));

export function metaText(file: BuiltinFile, key: string): string {
  const value = file.meta[key];
  assert(
    typeof value === 'string' && value,
    'INVALID_BUILTIN',
    `${file.path}：缺少元信息 ${key}。`,
  );
  return value;
}

export function metaList(file: BuiltinFile, key: string): string[] {
  const value = file.meta[key];
  assert(Array.isArray(value), 'INVALID_BUILTIN', `${file.path}：元信息 ${key} 需写成 [a, b]。`);
  return value;
}

export function requireTemplate(file: BuiltinFile): PromptPairTemplate {
  assert(file.template, 'INVALID_BUILTIN', `${file.path}：缺少模板正文。`);
  return { ...file.template };
}

export function filesIn(directory: string): BuiltinFile[] {
  return BUILTIN_FILES.filter((file) => file.path.startsWith(directory + '/'));
}

/** 通用创作方案或工具目录中声明了指定 operation 的模板。 */
export function builtinOperationTemplate(directory: string, operation: string) {
  const file = filesIn(directory).find(
    (candidate) => candidate.meta.operation === operation && !candidate.meta.template,
  );
  assert(file, 'INVALID_BUILTIN', `内置目录 ${directory} 缺少环节 ${operation} 的模板文件。`);
  return requireTemplate(file);
}
