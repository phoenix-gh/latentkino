import { describe, it, expect } from 'vitest';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import type { Mapping } from '../../src/shared/domain';
describe('aspect ratio mapping', () => {
  const template = { '1': { class_type: 'Video', inputs: { ratio: 'original' } } };
  const mapping: Mapping = {
    source: 'aspectRatio',
    nodeId: '1',
    input: 'ratio',
    transform: 'aspectRatioMap',
    aspectRatioValues: [
      { ratio: '16:9', value: 'landscape' },
      { ratio: '1:1', value: 1 },
    ],
  };
  it('maps exact workflow values and preserves their type without mutating the template', () => {
    expect(
      compileWorkflow({ template, mappings: [mapping] }, { aspectRatio: '16:9' })['1'].inputs.ratio,
    ).toBe('landscape');
    expect(
      compileWorkflow({ template, mappings: [mapping] }, { aspectRatio: '1:1' })['1'].inputs.ratio,
    ).toBe(1);
    expect(template['1'].inputs.ratio).toBe('original');
  });
  it('rejects missing or ambiguous mappings instead of falling back', () => {
    expect(() =>
      compileWorkflow({ template, mappings: [mapping] }, { aspectRatio: '9:16' }),
    ).toThrow(/9:16/);
    expect(() =>
      compileWorkflow(
        {
          template,
          mappings: [
            {
              ...mapping,
              aspectRatioValues: [
                { ratio: '16:9', value: 'a' },
                { ratio: '16:9', value: 'b' },
              ],
            },
          ],
        },
        { aspectRatio: '16:9' },
      ),
    ).toThrow();
  });
  it('preserves existing direct bindings', () => {
    expect(
      compileWorkflow(
        { template, mappings: [{ ...mapping, transform: 'identity' }] },
        { aspectRatio: '16:9' },
      )['1'].inputs.ratio,
    ).toBe('16:9');
  });
});
