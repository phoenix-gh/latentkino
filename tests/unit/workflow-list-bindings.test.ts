import { expect, test } from 'vitest';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import { detectListBindings, listBindingTargets } from '../../src/features/workflows/list-bindings';
import { acceptsReferenceSlot, bindingGaps } from '../../src/features/workflows/binding-rules';
import type { ApiWorkflow } from '../../src/shared/domain';

// 按 MiniMax H3 参考生视频工作流裁剪：动态输入 ref_images.ref_image_{n} 各连一个 LoadImage。
function referenceToVideoTemplate(): ApiWorkflow {
  return {
    '92': { class_type: 'SaveVideo', inputs: { video: ['136', 0] } },
    '136': {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: {
        prompt: ['138', 0],
        ref_image_size: 'match',
        'ref_images.ref_image_0': ['137', 0],
        'ref_images.ref_image_1': ['139', 0],
      },
    },
    '137': { class_type: 'LoadImage', inputs: { image: 'red_superboy_on_city_roof.png' } },
    '138': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'old' } },
    '139': { class_type: 'LoadImage', inputs: { image: 'mecha_dragon_lightning.png' } },
  };
}

test('dynamic reference image inputs are detected as one list binding', () => {
  expect(detectListBindings(referenceToVideoTemplate())).toEqual([
    {
      source: 'referenceImages',
      mediaKind: 'image',
      nodeId: '136',
      inputPattern: 'ref_images.ref_image_{n}',
      startIndex: 0,
      loader: { nodeId: '137', input: 'image' },
      required: false,
    },
  ]);
});

test('a list binding grows beyond the exported slot count and keeps order', () => {
  const template = referenceToVideoTemplate();
  const before = JSON.stringify(template);
  const [binding] = detectListBindings(template);
  const output = compileWorkflow(
    {
      template,
      mappings: [{ source: 'prompt', nodeId: '138', input: 'value' }],
      listBindings: [binding],
    },
    { prompt: '新提示词', referenceImages: ['a.png', 'b.png', 'c.png'] },
  );
  const consumer = output['136'].inputs;
  const slots = [0, 1, 2].map((index) => consumer[`ref_images.ref_image_${index}`] as string[]);
  expect(slots.map(([loaderId]) => output[loaderId].inputs.image)).toEqual([
    'a.png',
    'b.png',
    'c.png',
  ]);
  expect(slots.every(([loaderId]) => output[loaderId].class_type === 'LoadImage')).toBe(true);
  expect(consumer['ref_images.ref_image_3']).toBeUndefined();
  // 导出时的两个加载节点不再被引用，应被删除。
  expect(output['137']).toBeUndefined();
  expect(output['139']).toBeUndefined();
  expect(output['138'].inputs.value).toBe('新提示词');
  expect(JSON.stringify(template)).toBe(before);
});

test('fewer items shrink the list and an empty optional list clears every slot', () => {
  const template = referenceToVideoTemplate();
  const listBindings = detectListBindings(template);
  const single = compileWorkflow(
    { template, mappings: [], listBindings },
    { referenceImages: ['only.png'] },
  );
  expect(
    Object.keys(single['136'].inputs).filter((input) => input.startsWith('ref_images.')),
  ).toEqual(['ref_images.ref_image_0']);
  const empty = compileWorkflow({ template, mappings: [], listBindings }, { referenceImages: [] });
  expect(Object.keys(empty['136'].inputs).some((input) => input.startsWith('ref_images.'))).toBe(
    false,
  );
  expect(Object.values(empty).some((node) => node.class_type === 'LoadImage')).toBe(false);
});

test('a required list binding rejects submissions without items', () => {
  const template = referenceToVideoTemplate();
  const [binding] = detectListBindings(template);
  expect(() =>
    compileWorkflow(
      { template, mappings: [], listBindings: [{ ...binding, required: true }] },
      { referenceImages: [] },
    ),
  ).toThrow(expect.objectContaining({ code: 'MISSING_INPUT' }));
});

test('single-value mappings onto list-managed loaders are recognised as conflicts', () => {
  const template = referenceToVideoTemplate();
  const targets = listBindingTargets(template, detectListBindings(template));
  expect(targets.covers({ nodeId: '139', input: 'image' })).toBe(true);
  expect(targets.covers({ nodeId: '136', input: 'ref_images.ref_image_1' })).toBe(true);
  expect(targets.covers({ nodeId: '138', input: 'value' })).toBe(false);
});

test('reference list accepts any slot and mode gaps report missing bindings', () => {
  const template = referenceToVideoTemplate();
  const listBindings = detectListBindings(template);
  expect(acceptsReferenceSlot({ mappings: [], listBindings }, 7, 8)).toBe(true);
  expect(acceptsReferenceSlot({ mappings: [], listBindings: [] }, 0, 1)).toBe(false);
  expect(
    bindingGaps({ outputType: 'video', modes: ['Reference'], mappings: [], listBindings }),
  ).toEqual(['Reference 需要绑定提示词。']);
  expect(
    bindingGaps({ outputType: 'video', modes: ['I2VA'], mappings: [], listBindings: [] }),
  ).toEqual(['I2VA 需要绑定提示词。', 'I2VA 需要绑定首帧图片。']);
});
