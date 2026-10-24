import { assert } from '../../shared/domain';
const base = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'],
  reference = [
    'subject_definitions',
    'summary',
    'retention_analysis',
    'detailed_description',
    'overall_soundscape',
    'non_diegetic_music',
  ];
export function parseGeneratedPrompts(raw: string): { zh?: string; en: string } {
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
    if (
      typeof object.zh === 'string' &&
      object.zh.trim() &&
      typeof object.en === 'string' &&
      object.en.trim()
    )
      return { zh: object.zh.trim(), en: object.en.trim() };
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
