import type { Entity } from '../../shared/domain';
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
  // 早期副本中的模型规范（profiles）自第 4 期起不再读取，旧记录保留不删。
}
export interface PromptPreset extends Entity {
  name: string;
  description: string;
  builtin: boolean;
  /** 未设置表示适用于所有制作方式。 */
  productionMode?: ProductionMode;
  /** 不再出现在选择列表中，已引用的版本仍可读取。 */
  archived?: boolean;
  /** 内置方案对应的文件目录（相对 src/prompts/builtin），供界面提示从哪里修改。 */
  sourceDirectory?: string;
}
export interface PromptPresetVersion extends Entity {
  presetId: string;
  bundle: PromptBundle;
}
export interface VideoPromptConfig extends Entity {
  videoId: string;
  sourcePresetVersionId: string;
  bundle: PromptBundle;
}
