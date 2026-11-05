/**
 * H3 写法最终提示词的编写语言（设置 → 视频生成 → H3 提示词）：双语同时写中英两版；
 * 选中文或英文时只让模型写这一种，并提交这一种。界面和服务端共用这份定义。
 */
export const PROMPT_LANGUAGES = ['bilingual', 'zh', 'en'] as const;

export type PromptLanguage = (typeof PROMPT_LANGUAGES)[number];

export const PROMPT_LANGUAGE_LABELS: Record<PromptLanguage, string> = {
  bilingual: '双语',
  zh: '中文',
  en: '英文',
};

export function isPromptLanguage(value: unknown): value is PromptLanguage {
  return PROMPT_LANGUAGES.includes(value as PromptLanguage);
}
