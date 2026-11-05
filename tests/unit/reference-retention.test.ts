/**
 * 参考图的参考方式（H3 retention_analysis）：完整保留、部分保留、弱参考，各带一句保留说明。
 * 没设置或说明为空时，按素材类型给默认说明；场景默认不沿用参考图的机位和构图。
 */
import { expect, test } from 'vitest';
import { resolveReferenceRetention } from '../../src/shared/reference-retention';
import { writeH3FixedPrompt, type H3FixedInput } from '../../src/features/prompts/h3-fixed-adapter';

test('没设置时完整保留，场景的默认说明不沿用参考图的机位和构图', () => {
  const scene = resolveReferenceRetention(undefined, 'scene');
  expect(scene.level).toBe('fully_preserved');
  expect(scene.note).toContain('机位、构图和景别按各镜头的描述');
  expect(resolveReferenceRetention(undefined, 'character')).toEqual({
    level: 'fully_preserved',
    note: '保留参考图中的外形、配色和标志性特征。',
  });
});

test('弱参考和部分保留有各自的默认说明，填了说明就用填的', () => {
  expect(resolveReferenceRetention({ level: 'weak_reference' }, 'scene').note).toBe(
    '只参考环境的地貌、色调和氛围，不沿用参考图的机位、构图和景别。',
  );
  expect(
    resolveReferenceRetention({ level: 'partially_preserved', note: '  ' }, 'character').note,
  ).toContain('按镜头描述改变');
  expect(
    resolveReferenceRetention({ level: 'weak_reference', note: '只参考雨夜的色调' }, 'scene'),
  ).toEqual({ level: 'weak_reference', note: '只参考雨夜的色调' });
});

test('H3 固定转换按参考方式写 retention_analysis', () => {
  const input: H3FixedInput = {
    mode: 'Reference',
    seconds: 4,
    summary: '小刺跑过草地',
    beats: [{ start: 0, text: '@[小刺](v-hero)跑过@[草地](v-field)' }],
    ambience: '',
    visualStyle: '',
    references: [
      {
        number: 1,
        assetVersionId: 'v-hero',
        inputRole: 'character',
        name: '小刺',
        summary: '小刺猬',
        retention: { level: 'partially_preserved', note: '保留体型和配色，换上雨衣。' },
      },
      {
        number: 2,
        assetVersionId: 'v-field',
        inputRole: 'scene',
        name: '草地',
        summary: '开阔的草地',
        retention: { level: 'weak_reference', note: '只参考草地的色调和氛围。' },
      },
    ],
  };
  const prompt = writeH3FixedPrompt(input);
  expect(prompt).toContain(
    '<Subject 1> (appears in [Shot 1]): partially_preserved - 保留体型和配色，换上雨衣。',
  );
  expect(prompt).toContain(
    '<Subject 2> (appears in [Shot 1]): weak_reference - 只参考草地的色调和氛围。',
  );
});
