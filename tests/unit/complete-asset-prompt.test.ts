import { expect, test } from 'vitest';
import { assembleAssetImagePrompt } from '../../src/shared/asset-image-prompt';

test('complete asset prompts keep their chosen composition without appending legacy purposes', () => {
  expect(
    assembleAssetImagePrompt({
      type: 'character',
      prompt: '单张头像\n黄色雨衣领口',
      promptFormat: 'complete',
      project: { style: '新的项目风格' },
    }),
  ).toBe('单张头像\n黄色雨衣领口');
});
