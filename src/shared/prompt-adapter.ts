/**
 * 模型适配（提示词写法）：把与模型无关的中文描述改写为某个视频模型可直接使用的提示词。
 * 段落提示词固定分两步：先写中文描述，再按视频工作流对应的写法改写（ADR-0003）。
 */
import type { Mode } from './domain';

export type AdapterOutputType = 'video' | 'image';

/** 一次生成请求的动作：写中文描述，或按写法改写为最终提示词。 */
export type PromptRunStep = 'describe' | 'adapt';

export interface PromptPairText {
  systemPrompt: string;
  taskPrompt: string;
}

/** 写法按生成类型分别提供的改写模板。 */
export type AdapterRewrites = Partial<Record<Mode, PromptPairText>>;

export const BUILTIN_ADAPTER_IDS = {
  genericVideo: 'builtin:adapter:generic-video',
  h3: 'builtin:adapter:h3',
} as const;
