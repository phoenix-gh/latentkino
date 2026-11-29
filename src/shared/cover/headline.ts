/**
 * 本集标题分词与强调色归一化：
 * - 英文及连续字母数字仍按空白切词，兼容所有已有英文封面与强调下标；
 * - 中日韩文字与全角标点按单个字符切分且不额外插入空格，方便中文标题局部换色与自动换行。
 */
import type { CoverHeadline } from './types';

export interface CoverHeadlineToken {
  text: string;
  /** 当前 token 与下一个 token 之间在原文中是否有空白分隔。 */
  spaceAfter: boolean;
}

const CJK_OR_FULLWIDTH =
  /(\p{Script=Han}|[\u3000-\u303f\u3040-\u30ff\uac00-\ud7af\uff01-\uff60]|[^\s\p{Script=Han}\u3000-\u303f\u3040-\u30ff\uac00-\ud7af\uff01-\uff60]+)(\s*)/gu;

/** 把单行文本切成排版与强调色使用的最小片段，保留原始空白连接信息。 */
export function tokenizeCoverText(text: string): CoverHeadlineToken[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const tokens: CoverHeadlineToken[] = [];
  for (const match of trimmed.matchAll(CJK_OR_FULLWIDTH)) {
    tokens.push({
      text: match[1],
      spaceAfter: match[2].length > 0,
    });
  }
  if (tokens.length > 0) {
    tokens[tokens.length - 1] = { ...tokens[tokens.length - 1], spaceAfter: false };
  }
  return tokens;
}

/** 标题可点选强调色的词/字列表：英文按词，中文按单字。 */
export function headlineWords(text: string): string[] {
  return tokenizeCoverText(text).map((token) => token.text);
}

/** 去掉越界和重复的强调下标并升序排列；AI 返回的下标不可靠。 */
export function normalizeHeadline(headline: CoverHeadline): CoverHeadline {
  const count = headlineWords(headline.text).length;
  const emphasis = [...new Set(headline.emphasis)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < count)
    .sort((first, second) => first - second);
  return { text: headline.text, emphasis };
}
