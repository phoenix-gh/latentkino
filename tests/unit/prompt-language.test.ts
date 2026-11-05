/**
 * H3 写法的提示词编写语言：双语、只写中文、只写英文。
 * 输出要求按设置改写；解析时只认设置要求的语言；写回时另一种语言的旧内容保留并标为需要重新翻译。
 */
import { expect, test } from 'vitest';
import {
  STORYBOARD_OUTPUT_CONTRACTS,
  ADAPTER_REWRITE_OUTPUT_CONTRACT,
} from '../../src/features/prompts/operations/output-contracts';
import { withPromptLanguage } from '../../src/features/prompts/prompt-language';
import {
  mergeWrittenPrompts,
  parseGeneratedPrompts,
} from '../../src/features/authoring/parse-prompts';
import type { PromptPair } from '../../src/shared/domain';

test('双语时输出要求不变，单语言时只要求返回对应的字段', () => {
  const grid = STORYBOARD_OUTPUT_CONTRACTS.storyboardGrid;
  expect(withPromptLanguage(grid, 'bilingual')).toBe(grid);
  const chinese = withPromptLanguage(grid, 'zh');
  expect(chinese).toContain('只包含 zh');
  expect(chinese).not.toContain('包含 zh、en');
  // 输出要求后半段（怎么写图片提示词）保留。
  expect(chinese).toContain('左上角标序号');
  const english = withPromptLanguage(ADAPTER_REWRITE_OUTPUT_CONTRACT, 'en');
  expect(english).toContain('只包含 en');
  expect(english).not.toContain('包含 zh、en');
});

test('解析最终提示词只认设置要求的语言', () => {
  expect(() => parseGeneratedPrompts('{"zh":"只有中文"}')).toThrow(
    expect.objectContaining({ code: 'INVALID_PROMPTS' }),
  );
  expect(parseGeneratedPrompts('{"zh":"只有中文"}', 'zh')).toEqual({ zh: '只有中文' });
  expect(parseGeneratedPrompts('{"en":"English only"}', 'en')).toEqual({ en: 'English only' });
  // 模型多写了另一种语言时只取设置要求的那一种。
  expect(parseGeneratedPrompts('{"zh":"中文","en":"English"}', 'zh')).toEqual({ zh: '中文' });
  expect(() => parseGeneratedPrompts('{"en":"English only"}', 'zh')).toThrow(
    expect.objectContaining({ code: 'INVALID_PROMPTS' }),
  );
});

test('只写一种语言时提交那种语言，另一种语言的旧内容保留并标为需要重新翻译', () => {
  const previous: PromptPair = {
    zh: '旧中文',
    en: 'old English',
    submitLanguage: 'en',
    syncState: 'synced',
  };
  expect(mergeWrittenPrompts(previous, { zh: '新中文' })).toEqual({
    zh: '新中文',
    en: 'old English',
    submitLanguage: 'zh',
    syncState: 'outdated',
  });
  expect(mergeWrittenPrompts({ ...previous, zh: '' }, { en: 'new English' })).toEqual({
    zh: '',
    en: 'new English',
    submitLanguage: 'en',
    syncState: 'synced',
  });
  // 双语都写了：保留原来选择的提交语言。
  expect(mergeWrittenPrompts(previous, { zh: '新中文', en: 'new English' })).toEqual({
    zh: '新中文',
    en: 'new English',
    submitLanguage: 'en',
    syncState: 'synced',
  });
});
