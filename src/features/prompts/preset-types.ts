import type { Entity, Mode } from '../../shared/domain';
import type { ProductionMode } from '../../shared/production-flows';
import type { PromptKey, PromptPairTemplate } from './catalog';
export type PromptOperation =
  | PromptKey
  | 'continuous:plan'
  | 'continuous:idea'
  | 'continuous:image'
  | 'continuous:first'
  | 'continuous:continue';
export interface PromptProfile {
  id: string;
  revision: number;
  name: string;
  outputType: 'image' | 'video';
  modes: Mode[];
  guides: Partial<Record<Mode | 'image', string>>;
}
export interface PromptBundle {
  schemaVersion: 1;
  productionMode: ProductionMode;
  operations: Partial<Record<PromptOperation, PromptPairTemplate>>;
  profiles: PromptProfile[];
}
export interface PromptPreset extends Entity {
  name: string;
  description: string;
  builtin: boolean;
  productionMode: ProductionMode;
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
