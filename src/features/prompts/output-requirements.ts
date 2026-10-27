import { getOperation } from './operations';
import type { PromptOperation } from './preset-types';

/** 界面说明与实际请求共用同一份输出约定。 */
export function outputRequirements(operation: PromptOperation): string {
  return getOperation(operation)?.outputContract ?? '';
}
