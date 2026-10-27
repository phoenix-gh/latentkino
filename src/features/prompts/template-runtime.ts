import { assert } from '../../shared/domain';
import type { PromptValues } from './editor-types';

export type { PromptValues } from './editor-types';

const TOKEN_PATTERN = /\{\{([\s\S]*?)\}\}/g;
export const TEMPLATE_MAX_LENGTH = 64_000;
export const PROMPT_MAX_LENGTH = 2_000_000;

export function templateVariables(text: string): string[] {
  return [...text.matchAll(TOKEN_PATTERN)].map((match) => match[1].trim());
}

export function validateTemplateText(text: string, allowedVariables: readonly string[]): void {
  assert(
    typeof text === 'string' && text.length <= TEMPLATE_MAX_LENGTH,
    'INVALID_TEMPLATE',
    '提示词模板必须为文字，且每项不超过 64000 个字符。',
  );
  const allowed = new Set(allowedVariables);
  const remainder = text.replace(TOKEN_PATTERN, (_token, raw: string) => {
    const name = raw.trim();
    assert(
      allowed.has(name),
      'UNKNOWN_PLACEHOLDER',
      `此环节不支持占位符：${name}。请从预设占位符中选择。`,
    );
    return '';
  });
  assert(
    !remainder.includes('{{'),
    'INVALID_PLACEHOLDER',
    '有未闭合的占位符，请使用 {{名称}} 格式。',
  );
}

/** 只遍历模板本身；上下文中的双花括号属于用户正文，不执行第二次替换。 */
export function renderTemplateTexts(
  texts: readonly string[],
  values: PromptValues,
  options: { allowedVariables?: readonly string[]; maxExpandedLength?: number } = {},
): string[] {
  let remaining = options.maxExpandedLength ?? PROMPT_MAX_LENGTH;
  return texts.map((text) => {
    validateTemplateText(text, options.allowedVariables ?? Object.keys(values));
    let expandedLength = text.length;
    text.replace(TOKEN_PATTERN, (token, raw: string) => {
      const key = raw.trim();
      const value = values[key];
      assert(
        value !== undefined && value !== null,
        'MISSING_PLACEHOLDER_VALUE',
        `任务缺少占位符内容：${key}。`,
      );
      expandedLength += String(value).length - token.length;
      assert(
        expandedLength <= remaining,
        'PROMPT_TOO_LARGE',
        '占位符展开后的提示词过大，请减少重复的上下文或工作流占位符。',
      );
      return token;
    });
    assert(expandedLength <= remaining, 'PROMPT_TOO_LARGE', '提示词内容过大。');
    remaining -= expandedLength;
    return text.replace(TOKEN_PATTERN, (_token, raw: string) => String(values[raw.trim()]));
  });
}
