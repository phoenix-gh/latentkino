import { expect, test } from 'vitest';
import { compileWorkflow, planDurations } from '../../src/features/workflows/compiler';
test('one standard parameter maps to multiple node inputs without mutating the template', () => {
  const template = {
    '1': { class_type: 'Text', inputs: { text: 'old' } },
    '2': { class_type: 'Latent', inputs: { width: 512 } },
    '3': { class_type: 'Video', inputs: { width: 512 } },
  };
  const before = JSON.stringify(template);
  const output = compileWorkflow(
    {
      template,
      mappings: [
        { source: 'prompt', nodeId: '1', input: 'text' },
        { source: 'width', nodeId: '2', input: 'width' },
        { source: 'width', nodeId: '3', input: 'width' },
      ],
    },
    { prompt: '一扇门', width: 1920 },
  );
  expect(output['1'].inputs.text).toBe('一扇门');
  expect(output['2'].inputs.width).toBe(1920);
  expect(output['3'].inputs.width).toBe(1920);
  expect(JSON.stringify(template)).toBe(before);
});
test('missing required inputs and invalid node inputs are rejected before submission', () => {
  const template = { '1': { class_type: 'Image', inputs: { image: '' } } };
  expect(() =>
    compileWorkflow(
      {
        template,
        mappings: [{ source: 'firstFrame', nodeId: '1', input: 'image', required: true }],
      },
      {},
    ),
  ).toThrow(expect.objectContaining({ code: 'MISSING_INPUT' }));
  expect(() =>
    compileWorkflow(
      { template, mappings: [{ source: 'prompt', nodeId: '1', input: 'unknown' }] },
      { prompt: 'x' },
    ),
  ).toThrow(expect.objectContaining({ code: 'INVALID_MAPPING' }));
});
test('long shots split into legal durations and discrete duration options are respected', () => {
  expect(planDurations(25, { maxSeconds: 10 })).toEqual([10, 10, 5]);
  expect(planDurations(13, { maxSeconds: 10, durationOptions: [5, 10] })).toEqual([10, 5]);
  expect(() => planDurations(13, { maxSeconds: 0 })).toThrow();
});
test('aspect ratio and the submitted prompt bind to explicitly selected inputs', () => {
  const template = {
    '1': {
      class_type: 'Video',
      inputs: { aspect_ratio: '1:1', text: 'sample', width: 512, height: 512 },
    },
  };
  const output = compileWorkflow(
    {
      template,
      mappings: [
        { source: 'aspectRatio', nodeId: '1', input: 'aspect_ratio' },
        { source: 'prompt', nodeId: '1', input: 'text' },
        { source: 'width', nodeId: '1', input: 'width' },
        { source: 'height', nodeId: '1', input: 'height' },
      ],
    },
    { aspectRatio: '9:16', prompt: '用户确认的提示词', width: 1080, height: 1920 },
  );
  expect(output['1'].inputs).toEqual({
    aspect_ratio: '9:16',
    text: '用户确认的提示词',
    width: 1080,
    height: 1920,
  });
  expect(template['1'].inputs.aspect_ratio).toBe('1:1');
});
test('unbound seed inputs receive the job seed so ComfyUI does not reuse cached results', () => {
  const template = {
    '1': { class_type: 'KSampler', inputs: { seed: 924834312445018, steps: 20 } },
    '2': { class_type: 'RandomNoise', inputs: { noise_seed: 261662374822964 } },
    '3': { class_type: 'KSampler', inputs: { seed: ['9', 0] } },
  };
  const output = compileWorkflow({ template, mappings: [] }, { seed: 12345 });
  expect(output['1'].inputs.seed).toBe(12345);
  expect(output['1'].inputs.steps).toBe(20);
  expect(output['2'].inputs.noise_seed).toBe(12345);
  expect(output['3'].inputs.seed).toEqual(['9', 0]);
});
test('a manual seed binding takes precedence over automatic seed filling', () => {
  const template = {
    '1': { class_type: 'KSampler', inputs: { seed: 1 } },
    '2': { class_type: 'KSampler', inputs: { seed: 2 } },
  };
  const output = compileWorkflow(
    { template, mappings: [{ source: 'seed', nodeId: '1', input: 'seed' }] },
    { seed: 99 },
  );
  expect(output['1'].inputs.seed).toBe(99);
  expect(output['2'].inputs.seed).toBe(2);
});
