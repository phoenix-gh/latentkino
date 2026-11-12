import { test, expect, vi } from 'vitest';
import { StudioError } from '../../src/shared/domain';
import { WorkflowAutoBinder } from '../../src/features/workflows/auto-bind';
import { mergeSuggestedBindings } from '../../src/features/workflows/binding-merge';
const template = {
  '1': { class_type: 'Text', inputs: { text: 'a door', api_key: 'private-workflow-key' } },
  '2': {
    class_type: 'Video',
    inputs: { positive: ['1', 0], ratio: '16:9', frames: 121, width: 512 },
  },
};
function setup(content: string) {
  const generate = vi.fn(async () => content),
    resolveProvider = vi.fn(() => ({
      models: [{ id: 'm', name: '测试模型', model: 'mock', timeoutMs: 1000 }],
    }));
  const settings = {
    resolveModel: () => {
      const provider = resolveProvider();
      return { provider, model: provider.models[0] };
    },
    resolveProvider,
  };
  return {
    binder: new WorkflowAutoBinder(settings as any, { generate } as any),
    generate,
    resolveProvider,
  };
}
test('AI binding validates real targets, preserves graph links, and conceals workflow credential fields', async () => {
  const { binder, generate } = setup(
    JSON.stringify({
      bindings: [
        { source: 'prompt', nodeId: '1', input: 'text', reason: '正向提示词' },
        { source: 'aspectRatio', nodeId: '2', input: 'ratio' },
        {
          source: 'durationSeconds',
          nodeId: '2',
          input: 'frames',
          transform: 'secondsToFrames',
          offset: 1,
        },
        { source: 'prompt', nodeId: '2', input: 'positive' },
        { source: 'fps', nodeId: 'missing', input: 'fps' },
      ],
      warnings: [],
    }),
  );
  const result = await binder.analyze({ template, outputType: 'video' });
  expect(result.mappings).toHaveLength(3);
  expect(result.warnings).toHaveLength(2);
  expect(result.mappings[2]).toMatchObject({ transform: 'secondsToFrames', offset: 1 });
  expect(JSON.stringify(generate.mock.calls)).not.toContain('private-workflow-key');
  expect(template['1'].inputs.api_key).toBe('private-workflow-key');
});
test('AI cannot silently return unsupported parameters or malformed content', async () => {
  for (const text of [
    'not json',
    JSON.stringify({ bindings: [{ source: 'executeCode', nodeId: '1', input: 'text' }] }),
  ]) {
    const { binder } = setup(text);
    await expect(binder.analyze({ template, outputType: 'video' })).rejects.toThrow(
      expect.objectContaining({ code: 'AI_BINDING_INVALID' }),
    );
  }
});
test('AI merge fills placeholders while retaining manual target bindings', () => {
  const current = [
    { source: 'prompt', nodeId: '1', input: 'text' },
    { source: 'aspectRatio', nodeId: '', input: '' },
  ];
  const result = mergeSuggestedBindings(current, [
    { source: 'negativePrompt', nodeId: '1', input: 'text' },
    { source: 'aspectRatio', nodeId: '2', input: 'ratio' },
    { source: 'width', nodeId: '2', input: 'width' },
  ]);
  expect(result.added).toBe(2);
  expect(result.mappings).toEqual([
    current[0],
    { source: 'aspectRatio', nodeId: '2', input: 'ratio' },
    { source: 'width', nodeId: '2', input: 'width' },
  ]);
  expect(current[1].nodeId).toBe('');
});
test('missing default model stops analysis before any model call', async () => {
  const generate = vi.fn();
  const binder = new WorkflowAutoBinder(
    {
      resolveModel: () => {
        throw new StudioError('MODEL_NOT_CONFIGURED');
      },
    } as any,
    { generate } as any,
  );
  await expect(binder.analyze({ template, outputType: 'video' })).rejects.toThrow(
    expect.objectContaining({ code: 'MODEL_NOT_CONFIGURED' }),
  );
  expect(generate).not.toHaveBeenCalled();
});
test('AI cannot index scalar prompts or bind workflow credential inputs', async () => {
  const { binder } = setup(
    JSON.stringify({
      bindings: [
        { source: 'prompt', nodeId: '1', input: 'text', referenceIndex: 0 },
        { source: 'prompt', nodeId: '1', input: 'api_key' },
      ],
    }),
  );
  const result = await binder.analyze({ template, outputType: 'video' });
  expect(result.mappings).toHaveLength(0);
  expect(result.warnings).toHaveLength(2);
});
test('AI binding leaves all resolution tiers unconfigured until explicitly confirmed', async () => {
  const selector = {
    '9': {
      class_type: 'ResolutionSelector',
      inputs: { aspect_ratio: '16:9 (Widescreen)', megapixels: 0.4 },
    },
  };
  const { binder } = setup(
    JSON.stringify({
      bindings: [{ source: 'resolution', nodeId: '9', input: 'megapixels' }],
      warnings: [],
    }),
  );
  const result = await binder.analyze({ template: selector, outputType: 'video' });
  expect(result.mappings[0]).toMatchObject({
    source: 'resolution',
    transform: 'resolutionMap',
    resolutionValues: [],
  });
});
