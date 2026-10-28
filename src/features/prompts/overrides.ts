/**
 * 提示词模板的来源规则（ADR-0003）：src/prompts/builtin 下的内置文件是只读默认值，
 * 用户修改后在数据库保存一份自定义覆盖它；重置即删除自定义。不分视频级、项目级，没有版本号。
 *
 * 每份模板以内置文件路径为编号，所有请求、预览和编辑都经由这里读取模板文字。
 */
import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import { BUILTIN_FILES, metaText, requireTemplate, type BuiltinFile } from './builtin-content';
import {
  ADAPTER_REWRITE_OPERATION_KEY,
  getOperation,
  operationVariableKeys,
  type PromptPairTemplate,
} from './operations';
import { validateTemplateText } from './template-runtime';

const OVERRIDE_KIND = 'prompt_override';

export interface PromptOverride {
  path: string;
  systemPrompt: string;
  taskPrompt: string;
  /** 保存时内置内容的指纹；内置文件之后变化时提示“内置提示词已更新”。 */
  builtinHash: string;
}

export interface TemplateState {
  path: string;
  /** 模板所属环节，决定可用变量与输出约定。 */
  operation: string;
  name: string;
  builtin: PromptPairTemplate;
  current: PromptPairTemplate;
  customized: boolean;
  /** 自定义保存之后内置文件又有变化。 */
  builtinChanged: boolean;
  /** 自定义记录的版本号，仅用于并发保存检查；未自定义时为 0。 */
  revision: number;
}

function overrideId(path: string) {
  return `prompt-override:${path}`;
}

export function templateHash(pair: PromptPairTemplate) {
  return createHash('sha256')
    .update(JSON.stringify([pair.systemPrompt, pair.taskPrompt]))
    .digest('hex');
}

export function builtinTemplateFile(path: string): BuiltinFile & { template: PromptPairTemplate } {
  const file = BUILTIN_FILES.find((candidate) => candidate.path === path);
  assert(file?.template, 'TEMPLATE_NOT_FOUND', `内置提示词 ${path} 不存在。`);
  return file as BuiltinFile & { template: PromptPairTemplate };
}

/** 适配器目录下的改写模板没有 operation 元信息，统一归入“模型适配 · 改写”。 */
export function templateOperation(path: string): string {
  if (path.startsWith('adapters/')) return ADAPTER_REWRITE_OPERATION_KEY;
  return metaText(builtinTemplateFile(path), 'operation');
}

function templateName(file: BuiltinFile) {
  const name = file.meta.name;
  if (typeof name === 'string' && name) return name;
  return getOperation(templateOperation(file.path))?.label ?? file.path;
}

function readOverride(db: StudioDb | undefined, path: string) {
  return db?.get<PromptOverride>(OVERRIDE_KIND, overrideId(path));
}

/** 本次请求实际使用的模板文字：有自定义用自定义，否则用内置文件。 */
export function effectiveTemplate(db: StudioDb | undefined, path: string) {
  const builtin = requireTemplate(builtinTemplateFile(path));
  const override = readOverride(db, path)?.data;
  return {
    path,
    pair: override
      ? { systemPrompt: override.systemPrompt, taskPrompt: override.taskPrompt }
      : builtin,
    customized: !!override,
  };
}

export function validateTemplate(path: string, pair: PromptPairTemplate) {
  const variables = operationVariableKeys(templateOperation(path));
  validateTemplateText(pair.systemPrompt, variables);
  validateTemplateText(pair.taskPrompt, variables);
  assert(
    pair.systemPrompt.trim() || pair.taskPrompt.trim(),
    'EMPTY_TEMPLATE',
    '系统提示词和任务提示词不能同时为空。',
  );
}

export class PromptOverrideService {
  constructor(private db: StudioDb) {}

  describe(path: string): TemplateState {
    const file = builtinTemplateFile(path);
    const builtin = requireTemplate(file);
    const stored = readOverride(this.db, path);
    return {
      path,
      operation: templateOperation(path),
      name: templateName(file),
      builtin,
      current: stored
        ? { systemPrompt: stored.data.systemPrompt, taskPrompt: stored.data.taskPrompt }
        : builtin,
      customized: !!stored,
      builtinChanged: !!stored && stored.data.builtinHash !== templateHash(builtin),
      revision: stored?.revision ?? 0,
    };
  }

  /** 保存自定义；内容与内置文件完全相同时视为重置，不留下多余记录。 */
  save(input: PromptPairTemplate & { path: string; expectedRevision: number }): TemplateState {
    const builtin = requireTemplate(builtinTemplateFile(input.path));
    const pair = { systemPrompt: input.systemPrompt, taskPrompt: input.taskPrompt };
    validateTemplate(input.path, pair);
    if (templateHash(pair) === templateHash(builtin))
      return this.reset({ path: input.path, expectedRevision: input.expectedRevision });
    this.db.put<PromptOverride>(
      OVERRIDE_KIND,
      overrideId(input.path),
      { path: input.path, ...pair, builtinHash: templateHash(builtin) },
      input.expectedRevision,
    );
    return this.describe(input.path);
  }

  /** 重置：删除自定义，恢复为内置文件内容。 */
  reset(input: { path: string; expectedRevision?: number }): TemplateState {
    builtinTemplateFile(input.path);
    this.db.remove(
      OVERRIDE_KIND,
      overrideId(input.path),
      input.expectedRevision === 0 ? undefined : input.expectedRevision,
    );
    return this.describe(input.path);
  }

  /** 已自定义的模板路径，供列表标记“已修改”。 */
  customizedPaths(): string[] {
    return this.db.list<PromptOverride>(OVERRIDE_KIND).map((override) => override.path);
  }
}
