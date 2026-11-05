import { assert, type PromptPair } from '../../shared/domain';
import type { PromptLanguage } from '../../shared/prompt-language';
const base = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'],
  reference = [
    'subject_definitions',
    'summary',
    'retention_analysis',
    'detailed_description',
    'overall_soundscape',
    'non_diegetic_music',
  ];
/** 模型写出的提示词，按提示词编写语言只含一种或两种语言。 */
export type WrittenPrompts = { zh?: string; en?: string };

/**
 * 解析最终提示词：双语 JSON 只在两种语言都有时接受；只写一种语言时只取那一种；
 * 也接受 H3 正文和 H3 字段对象（记为英文）。
 */
export function parseGeneratedPrompts(
  raw: string,
  language: PromptLanguage = 'bilingual',
): WrittenPrompts {
  let text = raw.trim();
  const fence = text.match(/^```(?:[a-zA-Z0-9_-]+)?\s*\n?([\s\S]*?)\n?```$/);
  if (fence) text = fence[1].trim();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    /* Native H3 prompts are ordinary text. */
  }
  if (typeof json === 'string') text = json.trim();
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const object = json as Record<string, unknown>;
    const zh = typeof object.zh === 'string' ? object.zh.trim() : '';
    const en = typeof object.en === 'string' ? object.en.trim() : '';
    if (language === 'bilingual' && zh && en) return { zh, en };
    if (language === 'zh' && zh) return { zh };
    if (language === 'en' && en) return { en };
    const fields =
      Object.hasOwn(object, 'subject_definitions') || Object.hasOwn(object, 'detailed_description')
        ? reference
        : base;
    if (
      fields.some((key) => Object.hasOwn(object, key) && object[key] !== null && object[key] !== '')
    )
      return {
        en: fields
          .filter((key) => object[key] !== undefined && object[key] !== null)
          .map(
            (key) =>
              `${key}: ${typeof object[key] === 'string' ? object[key] : JSON.stringify(object[key], null, 2)}`,
          )
          .join('\n\n'),
      };
    assert(
      false,
      'INVALID_PROMPTS',
      '返回内容无法写入提示词框：请返回 H3 正文、H3 字段对象，或包含 zh/en 的双语 JSON。原提示词已保留。',
    );
  }
  const heading = new RegExp(
    '(?:^|\\n)\\s*(?:#{1,6}\\s*)?(?:\\*\\*)?(?:' +
      [...new Set([...base, ...reference])].join('|') +
      ')(?:\\*\\*)?\\s*:',
    'i',
  );
  assert(
    heading.test(text),
    'INVALID_PROMPTS',
    '返回内容无法识别为 H3 提示词正文。原提示词已保留，请在 Log 查看实际返回。',
  );
  return { en: text };
}

/**
 * 把新写的最终提示词合进原来的提示词。两种语言都写了：保留原来选的提交语言；
 * 只写了一种：提交这一种，另一种语言的旧内容保留，有内容时标为需要重新翻译。
 */
export function mergeWrittenPrompts(previous: PromptPair, written: WrittenPrompts): PromptPair {
  if (written.zh && written.en)
    return { ...previous, zh: written.zh, en: written.en, syncState: 'synced' };
  const writtenLanguage = written.zh ? 'zh' : 'en';
  const other = writtenLanguage === 'zh' ? previous.en : previous.zh;
  return {
    ...previous,
    [writtenLanguage]: written[writtenLanguage] ?? '',
    submitLanguage: writtenLanguage,
    syncState: other.trim() ? 'outdated' : 'synced',
  };
}
