import { getOperation } from './operations';
import type { PromptOperation } from './preset-types';
import type { PromptPairTemplate } from './operations';

const STRUCTURED_OUTPUT_OPERATIONS = new Set([
  'assets',
  'storyboard',
  'storyboardImage',
  'storyboardGrid',
  'workflowBinding',
  'coverBrief',
  'coverDesign',
  'coverDescription',
  'coverTranslation',
  'subtitleTranslation',
  'continuous:plan',
  'continuous:image',
  'adapter:rewrite',
]);

export function requiresStructuredOutput(operation: string) {
  return STRUCTURED_OUTPUT_OPERATIONS.has(operation);
}

/** 仅解析器依赖固定结构的环节，保存时补齐输出格式约定。 */
export function ensureOutputRequirements(operation: string, pair: PromptPairTemplate) {
  const present = /\{\{\s*output_requirements\s*\}\}/.test(
    `${pair.systemPrompt}\n${pair.taskPrompt}`,
  );
  if (!requiresStructuredOutput(operation) || present) return { pair, inserted: false };
  return {
    pair: {
      ...pair,
      taskPrompt: `${pair.taskPrompt.trimEnd()}${pair.taskPrompt.trim() ? '\n\n' : ''}{{output_requirements}}`,
    },
    inserted: true,
  };
}

/** 界面说明与实际请求共用同一份输出约定。 */
export function outputRequirements(operation: PromptOperation): string {
  return getOperation(operation)?.outputContract ?? '';
}
