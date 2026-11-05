/**
 * 按 H3 提示词的编写语言改写输出要求（只用于 H3 写法，见 adapter-runtime）：双语时原样返回；
 * 只写一种语言时，把“包含 zh、en 两个字段”的要求换成只包含那一个字段，其余写法要求不变。
 */
import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import { isPromptLanguage, type PromptLanguage } from '../../shared/prompt-language';
import { BILINGUAL_JSON, CONTINUOUS_BILINGUAL_JSON } from './operations/output-contracts';

const PREFERENCE_KEY = 'prompt-language';

const SINGLE_LANGUAGE_JSON: Record<Exclude<PromptLanguage, 'bilingual'>, string> = {
  zh: '只返回 JSON 对象，只包含 zh 一个非空字符串（中文提示词），不写英文版本。',
  en: '只返回 JSON 对象，只包含 en 一个非空字符串（英文提示词），不写中文版本。',
};

/** 当前设置；没有设置过或没有数据库（示例预览）时为双语。 */
export function readPromptLanguage(db?: StudioDb): PromptLanguage {
  const value = db?.get<{ value?: unknown }>('preference', PREFERENCE_KEY)?.data.value;
  return isPromptLanguage(value) ? value : 'bilingual';
}

export function savePromptLanguage(db: StudioDb, language: unknown): PromptLanguage {
  assert(isPromptLanguage(language), 'INVALID_SETTING', '请选择双语、中文或英文。');
  db.put('preference', PREFERENCE_KEY, { value: language });
  return language;
}

export function withPromptLanguage(contract: string, language: PromptLanguage): string {
  if (language === 'bilingual') return contract;
  return contract
    .replace(CONTINUOUS_BILINGUAL_JSON, SINGLE_LANGUAGE_JSON[language])
    .replace(BILINGUAL_JSON, SINGLE_LANGUAGE_JSON[language]);
}
