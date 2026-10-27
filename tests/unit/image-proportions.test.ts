import { expect, test } from 'vitest';
import {
  imageModelSizes,
  imageSizeRatio,
  WORKFLOW_IMAGE_SIZES,
} from '../../src/shared/image-generation';
import type { ModelConfig } from '../../src/shared/domain';

const model: ModelConfig = {
  id: 'image',
  name: 'Image',
  model: 'gpt-image-2',
  kind: 'image',
  timeoutMs: 30000,
};

test('flexible image models and workflows offer the requested eight proportions', () => {
  const expected = ['2:3', '3:2', '4:3', '1:1', '9:16', '16:9', '21:9', '5:2'];
  expect(WORKFLOW_IMAGE_SIZES.map(imageSizeRatio)).toEqual(expected);
  expect(
    imageModelSizes(model)
      .filter((size) => size !== 'auto')
      .map(imageSizeRatio),
  ).toEqual(expected);
  expect(imageModelSizes({ ...model, model: 'gpt-image-1.5' })).not.toContain('1680x720');
  expect(imageModelSizes({ ...model, imageOptions: { sizes: ['1024x1024'] } })).toEqual([
    '1024x1024',
  ]);
});
