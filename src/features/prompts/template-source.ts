/**
 * 模板来源规则：决定一次请求实际使用哪一份模板文字。所有来源判断集中在这里，
 * 请求与预览都经由这些函数读取，避免各处各写一套优先级。
 */
import type { StudioDb } from '../../storage/database';
import type { PromptPairTemplate } from './operations';
import type { VideoPromptConfig } from './preset-types';
import { PROMPT_DEFINITIONS, type PromptKey } from './catalog';

/** override：本次调用传入的草稿；video：视频副本；builtin：内置文件（src/prompts/builtin）。 */
export type TemplateSource = 'override' | 'video' | 'builtin';

export interface SelectedTemplate {
  pair: PromptPairTemplate;
  source: TemplateSource;
  revision: number;
}

/**
 * 分镜制作与工具环节的来源：视频副本 → 内置文件。
 * 视频副本只在其中确实包含该环节时生效；早期副本缺少后来新增的环节时使用内置内容。
 * 旧版全局模板（preference/llm-template:*）自第 4 期起不再读取，记录保留不删。
 */
export function selectLegacyTemplate(
  db: StudioDb | undefined,
  key: PromptKey,
  videoId?: string,
): SelectedTemplate {
  const config = videoId
    ? db?.get<VideoPromptConfig>('video_prompt_config', `video-prompt:${videoId}`)?.data
    : undefined;
  const videoPair = config?.bundle.operations[key];
  const revision = config?.revision ?? 0;
  if (videoPair) return { pair: videoPair, source: 'video', revision };
  return { pair: PROMPT_DEFINITIONS[key].defaults, source: 'builtin', revision };
}

/**
 * 分镜环节的“已自定义”：与内置文件比较。
 * 持续镜头环节与来源方案版本比较（见 request-resolver）。
 */
export function isLegacyTemplateCustomized(key: PromptKey, pair: PromptPairTemplate): boolean {
  const defaults = PROMPT_DEFINITIONS[key].defaults;
  return pair.systemPrompt !== defaults.systemPrompt || pair.taskPrompt !== defaults.taskPrompt;
}
