/**
 * 模型适配：把与模型无关的中文描述改写为某个视频模型可直接使用的提示词。
 * 段落提示词固定分两步：先写中文描述，再由所选适配器改写。
 * 适配器独立于创作套装和视频，按不可变版本保存，生成时由用户手动选择。
 */
import type { Entity, Mode } from './domain';

export type AdapterOutputType = 'video' | 'image';

/** 一次生成请求的动作：写中文描述，或用适配器改写为最终提示词。 */
export type PromptRunStep = 'describe' | 'adapt';

export interface PromptPairText {
  systemPrompt: string;
  taskPrompt: string;
}

export interface PromptAdapter extends Entity {
  name: string;
  description: string;
  outputType: AdapterOutputType;
  modes: Mode[];
  builtin: boolean;
  archived?: boolean;
}

export interface PromptAdapterVersion extends Entity {
  adapterId: string;
  version: number;
  /** 把中文描述改写为最终提示词的模板，按生成类型分别填写。 */
  rewrites: Partial<Record<Mode, PromptPairText>>;
}

export type PromptAdapterListItem = PromptAdapter & { versions: PromptAdapterVersion[] };

/** 某个视频某个环节上次使用的适配器，作为下次的预选。 */
export interface PromptRunChoice {
  adapterVersionId?: string;
}

export interface PromptRunPreference extends Entity {
  videoId: string;
  operations: Partial<Record<string, PromptRunChoice>>;
}

export const BUILTIN_ADAPTER_IDS = {
  genericVideo: 'builtin:adapter:generic-video',
  h3: 'builtin:adapter:h3',
} as const;

/** 迁移旧版全局 H3 模板时创建的用户适配器，固定编号便于重复启动时识别。 */
export const MIGRATED_H3_ADAPTER_ID = 'migrated:adapter:h3';
