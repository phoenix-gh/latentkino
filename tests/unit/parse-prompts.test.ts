import { test, expect } from 'vitest';
import { parseGeneratedPrompts } from '../../src/features/authoring/parse-prompts';
const body =
  'integrated_multimodal_description: [Shot 1] She says: <d>[Chinese] 你好。</d>\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A';
test('native H3 text is preserved and mapped to English without inventing Chinese', () => {
  expect(parseGeneratedPrompts(body)).toEqual({ en: body });
  expect(parseGeneratedPrompts('```text\n' + body + '\n```')).toEqual({ en: body });
  expect(parseGeneratedPrompts(JSON.stringify(body))).toEqual({ en: body });
});
test('bilingual JSON and native H3 field objects are supported', () => {
  expect(parseGeneratedPrompts('{"zh":"中文", "en":"English"}')).toEqual({
    zh: '中文',
    en: 'English',
  });
  const native = JSON.stringify({
    integrated_multimodal_description: '[Shot 1] Action.',
    overall_soundscape: 'Wind.',
    non_diegetic_music: 'N/A',
  });
  expect(parseGeneratedPrompts(native).en).toContain('overall_soundscape: Wind.');
  expect(
    parseGeneratedPrompts(
      'subject_definitions: <Subject 1>\nsummary: A scene.\nretention_analysis: fully_preserved\ndetailed_description: Action.',
    ).en,
  ).toContain('retention_analysis');
});
test('unrelated or incomplete bilingual data is not mistaken for a successful prompt update', () => {
  for (const text of ['', 'ordinary reply', '{"zh":"only Chinese"}', '[]'])
    expect(() => parseGeneratedPrompts(text)).toThrow(
      expect.objectContaining({ code: 'INVALID_PROMPTS' }),
    );
});
