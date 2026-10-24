import { test, expect } from 'vitest';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import type { Mapping, ApiWorkflow } from '../../src/shared/domain';
const template: ApiWorkflow = {
  '1': { class_type: 'LoadImage', inputs: { image: 'old.png' } },
  '2': { class_type: 'LoadImage', inputs: { image: 'last.png' } },
  '3': {
    class_type: 'H3',
    inputs: { first: ['1', 0], mask: ['1', 1], last: ['2', 0], prompt: 'test' },
  },
};
const mappings: Mapping[] = [
  { source: 'firstFrame', nodeId: '1', input: 'image', required: false },
  { source: 'lastFrame', nodeId: '2', input: 'image', required: false },
];
test('absent optional images remove loaders and downstream links without changing the template', () => {
  const out = compileWorkflow({ template, mappings }, { firstFrame: 'new.png' });
  expect(out['1'].inputs.image).toBe('new.png');
  expect(out['2']).toBeUndefined();
  expect(out['3'].inputs).toEqual({ first: ['1', 0], mask: ['1', 1], prompt: 'test' });
  expect(template['2'].inputs.image).toBe('last.png');
  const none = compileWorkflow({ template, mappings }, {});
  expect(Object.keys(none)).toEqual(['3']);
  expect(none['3'].inputs).toEqual({ prompt: 'test' });
});
test('required images still reject; defaults and supplied images retain nodes', () => {
  expect(() =>
    compileWorkflow({ template, mappings: [{ ...mappings[0], required: true }] }, {}),
  ).toThrow('缺少必需参数');
  expect(
    compileWorkflow({ template, mappings: [{ ...mappings[0], defaultValue: 'fallback.png' }] }, {})[
      '1'
    ].inputs.image,
  ).toBe('fallback.png');
});
test('empty indexed reference lists remove image loaders and missing direct optional inputs omit stale values', () => {
  const out = compileWorkflow(
    { template, mappings: [{ ...mappings[0], source: 'referenceImages', referenceIndex: 0 }] },
    { referenceImages: [] },
  );
  expect(out['1']).toBeUndefined();
  expect(out['3'].inputs.first).toBeUndefined();
  const direct = compileWorkflow(
    {
      template: { '1': { class_type: 'H3', inputs: { image: 'stale.png', prompt: 'test' } } },
      mappings: [{ source: 'firstFrame', nodeId: '1', input: 'image' }],
    },
    {},
  );
  expect(direct['1'].inputs).toEqual({ prompt: 'test' });
});
