import { expect, test } from 'vitest';
import {
  renderTemplateTexts,
  validateTemplateText,
} from '../../src/features/prompts/template-runtime';
import {
  buildTemplateEditorContext,
  buildFragmentEditorContext,
  previewMessages,
} from '../../src/features/prompts/placeholder-catalog';
import { PROMPT_KEYS } from '../../src/features/prompts/catalog';
import { CONTINUOUS_OPERATIONS } from '../../src/features/prompts/continuous-catalog';

test('template rendering expands once and accounts for repeated values across both messages', () => {
  expect(renderTemplateTexts(['{{asset}}', '{{asset}}'], { asset: '{{unknown}}' })).toEqual([
    '{{unknown}}',
    '{{unknown}}',
  ]);
  expect(() =>
    renderTemplateTexts(['{{asset}}{{asset}}'], { asset: 'a'.repeat(1_000_001) }),
  ).toThrow(/过大/);
  expect(() =>
    renderTemplateTexts(['{{asset}}', '{{asset}}'], { asset: 'a'.repeat(1_000_001) }),
  ).toThrow(/过大/);
});

test('every registered placeholder has a useful Chinese name, source and specific format', () => {
  for (const operation of [...PROMPT_KEYS, ...CONTINUOUS_OPERATIONS]) {
    for (const descriptor of buildTemplateEditorContext(operation).descriptors ?? []) {
      expect(descriptor.label).toMatch(/[\u4e00-\u9fff]/);
      expect(descriptor.description).not.toContain(`的${descriptor.key}原样`);
      expect(descriptor.source).not.toBe('当前任务上下文');
      expect(descriptor.format).not.toBe('文字或数值');
    }
  }
});

test('the unbound fragment directory includes video and asset variables with explicit example contexts', () => {
  const context = buildFragmentEditorContext('adapter:rewrite');
  expect(context.allowedVariables).toEqual(
    expect.arrayContaining([
      'project_name',
      'shot_description',
      'target_seconds',
      'first_frame',
      'generation_plan',
      'asset_design',
    ]),
  );
  expect(context.exampleValues.source_description).toBeTruthy();
  expect(context.currentValues).toBeUndefined();
});

test('full preview shows message text and safe image summaries', () => {
  const result = previewMessages([
    { role: 'system', content: '实际规则' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '实际任务' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJDRA==' } },
      ],
    },
  ]);
  expect(result.system).toBe('实际规则');
  expect(result.task).toContain('实际任务');
  expect(result.task).toContain('参考图片');
  expect(result.task).not.toContain('base64');
  expect(result.task).not.toContain('role');
});

test('template validation reports malformed, unknown, missing and oversized inputs', () => {
  expect(() => validateTemplateText('{{name', ['name'])).toThrow(/未闭合/);
  expect(() => validateTemplateText('{{other}}', ['name'])).toThrow(/other/);
  expect(() => validateTemplateText('x'.repeat(64_001), [])).toThrow(/64000/);
  expect(() => renderTemplateTexts(['{{name}}'], {})).toThrow(/name/);
});

test('placeholder examples vary with asset type and generation mode and never become current values', () => {
  const scene = buildTemplateEditorContext('asset:design', {
    assetType: 'scene',
    allowedVariables: ['character_json', 'context_json'],
  });
  expect(scene.exampleValues.character_json).toBe('null');
  expect(scene.currentValues).toBeUndefined();
  expect(
    buildTemplateEditorContext('asset:scene:design', { allowedVariables: ['visual_style'] })
      .descriptors?.[0].source,
  ).toBe('所属项目的画风设置');
  expect(scene.descriptors?.every((descriptor) => descriptor.availability === 'unavailable')).toBe(
    true,
  );
  const first = buildTemplateEditorContext('adapter:rewrite', { generationMode: 'I2VA' });
  const last = buildTemplateEditorContext('adapter:rewrite', { generationMode: 'L2VA' });
  expect(JSON.parse(String(first.exampleValues.first_frame))).toMatchObject({
    inputRole: 'first_frame',
  });
  expect(JSON.parse(String(last.exampleValues.first_frame))).toBeNull();
  expect(JSON.parse(String(last.exampleValues.context_json)).generation_mode).toBe('L2VA');
});

test('continuous examples use actual AssetRef shapes and operation-specific descriptions', () => {
  const continuous = buildTemplateEditorContext('continuous:continue', { generationMode: 'I2VA' });
  const context = JSON.parse(String(continuous.exampleValues.context_json));
  expect(context.generation_plan[0]).toMatchObject({ index: 1, seconds: 5 });
  expect(context.first_frame).toMatchObject({
    assetVersionId: 'example-image-version',
    role: 'first_frame',
    slot: 0,
  });
  expect(context).not.toHaveProperty('input_manifest');
  expect(context.source_frame.point).toMatchObject({
    index: 120,
    ptsUs: 5_000_000,
    endUs: 5_041_667,
  });
  expect(
    continuous.descriptors?.find((descriptor) => descriptor.key === 'reference_assets')
      ?.description,
  ).toContain('assetVersionId');
  expect(
    buildTemplateEditorContext('script').descriptors?.find(
      (descriptor) => descriptor.key === 'context_json',
    )?.description,
  ).toContain('项目素材');
});
