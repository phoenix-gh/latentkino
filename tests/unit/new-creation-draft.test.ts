import { expect, test } from 'vitest';
import {
  hasCreationContent,
  withoutCreationContent,
} from '../../src/features/assets/new-creation-draft';

test('只有模型和尺寸选择的草稿不算未完成的创作', () => {
  expect(hasCreationContent({})).toBe(false);
  expect(
    hasCreationContent({ source: 'openai', providerId: 'p', modelId: 'm', size: '1024x1024' }),
  ).toBe(false);
  expect(hasCreationContent({ name: '  ', design: '', referenceImages: [], creationIds: [] })).toBe(
    false,
  );
});

test('填写过名称、描述、参考图或已有生成结果都算未完成的创作', () => {
  expect(hasCreationContent({ name: '雨夜街道' })).toBe(true);
  expect(hasCreationContent({ brief: '黄色雨衣' })).toBe(true);
  expect(hasCreationContent({ design: '霓虹灯映照雨中的街道' })).toBe(true);
  expect(hasCreationContent({ creationIds: ['creation-1'] })).toBe(true);
  expect(hasCreationContent({ referenceImages: [{ id: 'image-1' }] as never })).toBe(true);
});

test('新建时丢弃创作内容，保留模型、尺寸等生成选择', () => {
  expect(
    withoutCreationContent({
      source: 'openai',
      providerId: 'p',
      modelId: 'm',
      model: 'gpt-image',
      manualApi: false,
      workflowId: 'w',
      size: '1024x1024',
      name: '雨夜街道',
      type: 'scene',
      brief: '雨夜',
      design: '霓虹灯',
      prompt: '提示词',
      promptFormat: 'complete',
      finalPrompt: '提示词',
      finalPromptFormat: 'complete',
      templateSelections: { design: 'x' },
      referenceImages: [{ id: 'image-1' }] as never,
      creationIds: ['creation-1'],
    }),
  ).toEqual({
    source: 'openai',
    providerId: 'p',
    modelId: 'm',
    model: 'gpt-image',
    manualApi: false,
    workflowId: 'w',
    size: '1024x1024',
  });
});
