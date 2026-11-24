import englishMessages from './en.json';
import englishErrors from './errors.en.json';

export type InterfaceLanguage = 'zh' | 'en';
export type LanguagePreference = InterfaceLanguage | 'system';

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || value === 'zh' || value === 'en';
}

export function resolveInterfaceLanguage(
  preference: LanguagePreference,
  systemLanguages: readonly string[],
): InterfaceLanguage {
  if (preference !== 'system') return preference;
  for (const locale of systemLanguages) {
    const language = locale.toLowerCase().split(/[-_]/)[0];
    if (language === 'zh' || language === 'en') return language;
  }
  return 'en';
}

const english: Readonly<Record<string, string>> = { ...englishMessages, ...englishErrors };

/** 只翻译界面消息模板；插值保留项目名、文件名、提示词等原文。 */
export function formatInterfaceText(
  language: InterfaceLanguage,
  source: string,
  values: readonly unknown[] = [],
): string {
  const template = language === 'en' && Object.hasOwn(english, source) ? english[source] : source;
  if (!values.length) return template;
  return template.replace(/\{(\d+)\}/g, (token, index) =>
    Number(index) < values.length ? String(values[Number(index)] ?? '') : token,
  );
}

const errorPatterns = Object.keys(englishErrors)
  .filter((source) => source.includes('{0}'))
  .map((source) => {
    const parts = source.split(/\{\d+\}/g);
    const escaped = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return {
      source,
      prefix: parts[0],
      pattern: new RegExp('^' + escaped.join('([\\s\\S]*?)') + '$'),
    };
  });

/** 后台错误携带运行时文件名、数量等参数，只匹配应用声明过的错误模板。 */
export function formatInterfaceError(language: InterfaceLanguage, message: string) {
  if (language === 'zh') return message;
  if (Object.hasOwn(english, message)) return english[message];
  if (message.length > 2000) return message;
  for (const { source, prefix, pattern } of errorPatterns) {
    if (!message.startsWith(prefix)) continue;
    const match = pattern.exec(message);
    if (match) return formatInterfaceText(language, source, match.slice(1));
  }
  return message;
}
