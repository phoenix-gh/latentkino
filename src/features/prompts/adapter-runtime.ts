/**
 * 段落提示词的两步执行：第一步创作环节只写中文描述，第二步用所选适配器的改写模板生成最终提示词。
 * 分镜制作与持续镜头共用这里，保证同一适配器在两种制作方式下写法一致。
 */
import type { StudioDb } from '../../storage/database';
import { assert, type Mode } from '../../shared/domain';
import type { PromptRunStep } from '../../shared/prompt-adapter';
import type { LlmLogContext } from '../../shared/llm-log';
import { PromptAdapterService } from './adapter-service';
import {
  ADAPTER_REWRITE_OPERATION_KEY,
  ADAPTER_REWRITE_OUTPUT_CONTRACT,
  operationVariableKeys,
} from './operations';
import { renderTemplateTexts, type PromptValues } from './template-runtime';

const RUN_STEPS: readonly PromptRunStep[] = ['describe', 'adapt'];

export function assertRunStep(step: unknown): asserts step is PromptRunStep {
  assert(RUN_STEPS.includes(step as PromptRunStep), 'INVALID_EXECUTION', '请选择写描述或适配。');
}

/** 读取适配器并确认它是视频适配器、支持本次生成类型且有对应改写模板。 */
function videoAdapterForMode(db: StudioDb, adapterVersionId: string, mode: Mode) {
  const { adapter, version } = new PromptAdapterService(db).get({ versionId: adapterVersionId });
  assert(
    adapter.outputType === 'video' && adapter.modes.includes(mode),
    'ADAPTER_INCOMPATIBLE',
    `所选适配器不支持 ${mode}，请换一个适配器。`,
  );
  const rewrite = version.rewrites[mode];
  assert(rewrite, 'ADAPTER_INCOMPATIBLE', `所选适配器缺少 ${mode} 的改写模板。`);
  return { adapter, version, rewrite };
}

/**
 * 第二步“适配”：把中文描述交给适配器改写。
 * values 需提供 H3 环节的同名变量；brief 与 source_description 一律填入待改写的描述，
 * 描述为空时退回镜头描述，等价于旧版直接按镜头描述编写 H3 提示词。
 */
export function buildRewriteRequest(
  db: StudioDb,
  input: { adapterVersionId: string; mode: Mode; values: PromptValues; description?: string },
) {
  const { adapter, version, rewrite } = videoAdapterForMode(db, input.adapterVersionId, input.mode);
  const source = input.description?.trim() || String(input.values.shot_description ?? '').trim();
  assert(source, 'EMPTY_DESCRIPTION', '请先填写镜头描述或写出中文描述。');
  const values: PromptValues = {
    ...input.values,
    brief: source,
    source_description: source,
    output_requirements: ADAPTER_REWRITE_OUTPUT_CONTRACT,
  };
  const [system, task] = renderTemplateTexts([rewrite.systemPrompt, rewrite.taskPrompt], values, {
    allowedVariables: operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY),
  });
  // 与其他请求的模板元数据同形，调用方可以统一读取 profileId 等可选字段。
  const template: NonNullable<LlmLogContext['template']> = {
    key: ADAPTER_REWRITE_OPERATION_KEY,
    label: `模型适配 · ${adapter.name} · ${input.mode}`,
    revision: version.version,
    customized: !adapter.builtin,
    source: 'adapter',
    adapterVersionId: version.id,
    step: 'adapt',
  };
  return {
    messages: [
      { role: 'system' as const, content: system },
      { role: 'user' as const, content: task },
    ],
    values,
    template,
  };
}
