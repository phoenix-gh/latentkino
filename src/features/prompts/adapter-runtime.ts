/**
 * 段落提示词的两步执行：第一步创作环节只写中文描述，第二步按工作流对应的写法生成最终提示词。
 * 分镜制作与持续镜头共用这里，保证同一适配器在两种制作方式下写法一致。
 */
import type { StudioDb } from '../../storage/database';
import { assert, type Mode, type Workflow } from '../../shared/domain';
import type { PromptRunStep } from '../../shared/prompt-adapter';
import type { LlmLogContext } from '../../shared/llm-log';
import { adapterName, adapterTemplatePath, workflowAdapterId } from './adapter-templates';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import { effectiveTemplate, templateHash } from './overrides';
import {
  ADAPTER_REWRITE_OPERATION_KEY,
  ADAPTER_REWRITE_OUTPUT_CONTRACT,
  operationVariableKeys,
} from './operations';
import { renderTemplateTexts, type PromptValues } from './template-runtime';
import { readPromptLanguage, withPromptLanguage } from './prompt-language';
import type { PromptLanguage } from '../../shared/prompt-language';

const RUN_STEPS: readonly PromptRunStep[] = ['describe', 'adapt'];

export function assertRunStep(step: unknown): asserts step is PromptRunStep {
  assert(RUN_STEPS.includes(step as PromptRunStep), 'INVALID_EXECUTION', '请选择写描述或适配。');
}

/**
 * 第二步“适配”：把中文描述交给工作流对应的写法改写为最终提示词。
 * values 需提供 H3 环节的同名变量；brief 与 source_description 一律填入待改写的描述，
 * 描述为空时退回镜头描述，等价于旧版直接按镜头描述编写 H3 提示词。
 */
export function buildRewriteRequest(
  db: StudioDb,
  input: {
    workflow?: Workflow;
    mode: Mode;
    values: PromptValues;
    description?: string;
    /** H3 写法的提示词编写语言；缺省时读取设置。其他写法固定双语。 */
    language?: PromptLanguage;
  },
) {
  const adapterId = workflowAdapterId(input.workflow);
  const selected = effectiveTemplate(db, adapterTemplatePath(adapterId, input.mode));
  // 只有 H3 写法按“提示词编写”设置只写一种语言；结果解析要用返回的 language。
  const language: PromptLanguage =
    adapterId === BUILTIN_ADAPTER_IDS.h3 ? (input.language ?? readPromptLanguage(db)) : 'bilingual';
  const source = input.description?.trim() || String(input.values.shot_description ?? '').trim();
  assert(source, 'EMPTY_DESCRIPTION', '请先填写镜头描述或写出中文描述。');
  const values: PromptValues = {
    ...input.values,
    brief: source,
    source_description: source,
    output_requirements: withPromptLanguage(ADAPTER_REWRITE_OUTPUT_CONTRACT, language),
  };
  const [system, task] = renderTemplateTexts(
    [selected.pair.systemPrompt, selected.pair.taskPrompt],
    values,
    { allowedVariables: operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY) },
  );
  // 与其他请求的模板元数据同形，调用方可以统一读取。
  const template: NonNullable<LlmLogContext['template']> = {
    key: ADAPTER_REWRITE_OPERATION_KEY,
    label: `模型写法 · ${adapterName(adapterId)} · ${input.mode}`,
    revision: 0,
    customized: selected.customized,
    source: selected.customized ? 'custom' : 'builtin',
    path: selected.path,
    step: 'adapt',
  };
  return {
    messages: [
      { role: 'system' as const, content: system },
      { role: 'user' as const, content: task },
    ],
    values,
    template,
    language,
    // 生成期间写法被修改时，返回的结果不应写回。
    operationRevision: `adapt:${selected.path}:${templateHash(selected.pair)}`,
  };
}
