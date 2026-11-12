/** 本集标题：按空白切词，强调词用词下标表示。 */
import type { CoverHeadline } from './types';

export function headlineWords(text: string) {
  return text.split(/\s+/).filter(Boolean);
}

/** 去掉越界和重复的强调词下标并升序排列；AI 返回的下标不可靠。 */
export function normalizeHeadline(headline: CoverHeadline): CoverHeadline {
  const count = headlineWords(headline.text).length;
  const emphasis = [...new Set(headline.emphasis)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < count)
    .sort((first, second) => first - second);
  return { text: headline.text, emphasis };
}
