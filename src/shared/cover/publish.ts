/** 发布用的多语言标题与简介。 */
import type { PublishText, VideoCover } from './types';

/** 标题和简介可选的语言；代码交给模型，名称给界面和提示词。 */
export const PUBLISH_LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: '英语' },
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁体中文' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'es', label: '西班牙语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'vi', label: '越南语' },
  { code: 'th', label: '泰语' },
  { code: 'id', label: '印尼语' },
];

/** 主语言：直接按剧本写；其他语言都从它翻译。 */
export const MAIN_PUBLISH_LANGUAGE = 'zh-Hans';

export const DEFAULT_PUBLISH_LANGUAGES = ['en'];

export function publishLanguageLabel(code: string) {
  return PUBLISH_LANGUAGES.find((language) => language.code === code)?.label ?? code;
}

/** 选中的语言，按 PUBLISH_LANGUAGES 的顺序，去掉不认识的代码。 */
export function coverPublishLanguages(cover: VideoCover): string[] {
  const selected = cover.publishLanguages ?? DEFAULT_PUBLISH_LANGUAGES;
  return PUBLISH_LANGUAGES.map((language) => language.code).filter((code) =>
    selected.includes(code),
  );
}

/** 各语言的标题和简介；旧版单语言的内容当作英语。 */
export function coverPublishTexts(cover: VideoCover): Record<string, PublishText> {
  if (cover.publishTexts) return cover.publishTexts;
  if (!cover.publishTitle && !cover.description) return {};
  return { en: { title: cover.publishTitle ?? '', description: cover.description ?? '' } };
}

/** 简介里的 #话题：话题直接写在简介正文中，发布时按出现顺序去重提取。 */
export function publishTopics(description: string): string[] {
  const topics = Array.from(
    description.matchAll(/(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)/gu),
    (match) => match[1],
  );
  return [...new Set(topics)];
}
