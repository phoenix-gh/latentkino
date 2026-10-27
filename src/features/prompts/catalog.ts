/**
 * 分镜制作与工具环节的兼容视图，数据来自 operations/registry。
 * 新代码请直接使用 operations 中的 getOperation、operationVariableKeys。
 */
import {
  OPERATIONS,
  STORYBOARD_OPERATION_KEYS,
  type PromptPairTemplate,
  type StoryboardOperationKey,
} from './operations';

export type { PromptPairTemplate } from './operations';

export const PROMPT_KEYS = STORYBOARD_OPERATION_KEYS;
export type PromptKey = StoryboardOperationKey;

export interface PromptDefinition {
  label: string;
  defaults: PromptPairTemplate;
  variables: readonly (readonly [string, string])[];
  outputRequirements: string;
}

export const PROMPT_DEFINITIONS = Object.fromEntries(
  PROMPT_KEYS.map((key): [PromptKey, PromptDefinition] => {
    const operation = OPERATIONS[key];
    return [
      key,
      {
        label: operation.label,
        defaults: operation.defaults!,
        variables: operation.variables,
        outputRequirements: operation.outputContract,
      },
    ];
  }),
) as Record<PromptKey, PromptDefinition>;
