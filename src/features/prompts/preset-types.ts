import type { ProductionMode } from '../../shared/production-flows';
import type { PromptKey, PromptPairTemplate } from './catalog';
export type PromptOperation =
  | PromptKey
  | 'continuous:plan'
  | 'continuous:idea'
  | 'continuous:image'
  | 'continuous:first'
  | 'continuous:continue';
export interface PromptBundle {
  schemaVersion: 1;
  /** 未设置表示适用于所有制作方式（创作方案同时包含分镜与持续镜头环节）。 */
  productionMode?: ProductionMode;
  operations: Partial<Record<PromptOperation, PromptPairTemplate>>;
}
