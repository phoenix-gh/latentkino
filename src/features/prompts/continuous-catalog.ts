/** 持续镜头环节的兼容导出，数据来自 operations/registry。 */
import type { PromptPairTemplate } from './catalog';
import type { PromptOperation } from './preset-types';
import { CONTINUOUS_OPERATION_KEYS, OPERATIONS, operationVariableKeys } from './operations';

export const CONTINUOUS_OPERATIONS = CONTINUOUS_OPERATION_KEYS;

export const CONTINUOUS_LABELS: Partial<Record<PromptOperation, string>> = Object.fromEntries(
  CONTINUOUS_OPERATION_KEYS.map((key) => [key, OPERATIONS[key].label]),
);

/** 持续镜头各环节共用同一份变量清单。 */
export const CONTINUOUS_VARIABLES = operationVariableKeys('continuous:plan');

/** 每次返回新对象，调用方可以放心写入视频副本。 */
export function continuousDefaults(): Partial<Record<PromptOperation, PromptPairTemplate>> {
  return Object.fromEntries(
    CONTINUOUS_OPERATION_KEYS.map((key) => [key, { ...OPERATIONS[key].defaults! }]),
  );
}
