import { expect, test } from 'vitest';
import type { ApiWorkflow, Workflow } from '../../src/shared/domain';
import { modelCatalog, modelName, modelPresets } from '../../src/shared/colab-library';
import {
  detectModelDependencies,
  matchDependency,
  taskModelDependencies,
} from '../../src/features/workflows/model-dependencies';

test('依赖跟随成品连线和实际输入，保留手动增删，忽略关闭的 LoRA', () => {
  const template: ApiWorkflow = {
    output: { class_type: 'SaveVideo', inputs: { model: ['loader', 0], vae: ['decoder', 0] } },
    loader: {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'old.gguf', lora_1: { on: false, lora: 'disabled.safetensors' } },
    },
    decoder: { class_type: 'VAELoader', inputs: { vae_name: 'omit.pt' } },
    other: { class_type: 'LoraLoader', inputs: { lora_name: 'other.pt' } },
  };
  expect(detectModelDependencies(template, ['output'])).toEqual(
    expect.arrayContaining([
      { name: 'old.gguf', category: 'diffusion_models' },
      { name: 'omit.pt', category: 'vae' },
    ]),
  );
  const workflow = {
    template,
    outputNodes: ['output'],
    modelDependencies: [
      { name: 'old.gguf', category: 'diffusion_models' },
      { name: 'folder/extra.pt', category: 'loras' },
    ],
  } as Workflow;
  const prompt = structuredClone(template);
  prompt.loader.inputs.unet_name = 'new.gguf';
  expect(taskModelDependencies(workflow, prompt)).toEqual([
    { name: 'new.gguf', category: 'diffusion_models' },
    { name: 'folder/extra.pt', category: 'loras' },
  ]);
});
test('列表按分类匹配并使用登记的下载源，跨分类同名需要明确选择', () => {
  const preset = modelPresets[0].model;
  const overridden = { ...preset, url: 'https://example.org/override' };
  const catalog = modelCatalog([overridden, { ...preset, category: 'checkpoints' }]);
  expect(matchDependency(preset, catalog).entry?.model.url).toBe(overridden.url);
  expect(matchDependency(preset, catalog).entry?.size).toBeUndefined();
  expect(matchDependency({ name: preset.name }, catalog)).toEqual({
    ambiguous: true,
    entry: undefined,
  });
  expect(matchDependency({ ...preset, category: 'loras' }, catalog).entry).toBeUndefined();
  expect(modelName.parse('folder\\nested.gguf')).toBe('folder/nested.gguf');
  expect(modelName.safeParse('../other/model.gguf').success).toBe(false);
});
