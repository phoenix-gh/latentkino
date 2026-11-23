/** 工作流只保存模型引用，按分类和文件名匹配应用模型列表。 */
import { z } from 'zod';
import {
  modelCategories,
  modelName,
  dependencyKey,
  type modelCatalog,
  type ColabModel,
} from '../../shared/colab-library';
import type { ApiNode, ApiWorkflow, Workflow } from '../../shared/domain';
import { detectOutputNodes } from './template-nodes';

export const dependencySchema = z.object({
  name: modelName,
  category: z.enum(modelCategories).optional(),
});
export type ModelDependency = z.infer<typeof dependencySchema>;

function unique(items: ModelDependency[]) {
  return [...new Map(items.map((item) => [dependencyKey(item), item])).values()];
}
function inputCategory(value: string): ColabModel['category'] | undefined {
  if (/clip.?vision/i.test(value)) return 'clip_vision';
  if (/control.?net/i.test(value)) return 'controlnet';
  if (/latent.?upscale/i.test(value)) return 'latent_upscale_models';
  if (/upscale/i.test(value)) return 'upscale_models';
  if (/lora/i.test(value)) return 'loras';
  if (/vae/i.test(value)) return 'vae';
  if (/ckpt|checkpoint/i.test(value)) return 'checkpoints';
  if (/unet|diffusion/i.test(value)) return 'diffusion_models';
  if (/text.?encoder|clip/i.test(value)) return 'text_encoders';
  if (/embedding/i.test(value)) return 'embeddings';
}
export function outputGraph(template: ApiWorkflow, outputs: string[]): ApiWorkflow {
  const nodes: ApiWorkflow = Object.create(null);
  const roots = outputs.filter((id) => template[id]);
  const pending = roots.length ? roots : detectOutputNodes(template);
  if (!pending.length) pending.push(...Object.keys(template));
  while (pending.length) {
    const id = pending.pop()!;
    const node = template[id];
    if (Object.hasOwn(nodes, id) || !node?.inputs) continue;
    nodes[id] = node;
    for (const value of Object.values(node.inputs)) {
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'string' &&
        Number.isInteger(value[1])
      )
        pending.push(value[0]);
    }
  }
  return nodes;
}
function visitModelInputs(
  node: ApiNode,
  visit: (item: ModelDependency, fields: Record<string, unknown>, input: string) => void,
) {
  function inspect(fields: Record<string, unknown>) {
    for (const [input, value] of Object.entries(fields)) {
      if (Array.isArray(value)) continue;
      // 一些 LoRA 节点将开关、权重和文件名保存在同一组选项中。
      if (value && typeof value === 'object') {
        const options = value as Record<string, unknown>;
        if (options.on !== false && options.enabled !== false) inspect(options);
        continue;
      }
      if (
        typeof value !== 'string' ||
        /^(text|prompt|filename_prefix|image|video|audio)$/i.test(input)
      )
        continue;
      const name = modelName.safeParse(value);
      if (!name.success) continue;
      const category =
        /clip.?vision/i.test(node.class_type) && /clip/i.test(input)
          ? 'clip_vision'
          : (inputCategory(input) ?? inputCategory(node.class_type));
      visit({ name: name.data, category }, fields, input);
    }
  }
  inspect(node.inputs);
}
export function colabPrompt(template: ApiWorkflow, outputs: string[]) {
  const prompt = structuredClone(outputGraph(template, outputs));
  // Windows 导出的子目录使用反斜杠，Colab 的加载器使用 Linux 文件名选项。
  for (const node of Object.values(prompt))
    visitModelInputs(node, (model, fields, input) => {
      fields[input] = model.name;
    });
  return prompt;
}
export function detectModelDependencies(
  template: ApiWorkflow,
  outputs: string[],
): ModelDependency[] {
  const items: ModelDependency[] = [];
  for (const node of Object.values(outputGraph(template, outputs)))
    visitModelInputs(node, (item) => items.push(item));
  return unique(items);
}

export function dependencyEdits(detected: ModelDependency[], selected = detected) {
  const original = new Set(detected.map(dependencyKey));
  const kept = new Set(selected.map(dependencyKey));
  return {
    added: selected.filter((item) => !original.has(dependencyKey(item))),
    removed: detected.filter((item) => !kept.has(dependencyKey(item))).map(dependencyKey),
  };
}
export function applyDependencyEdits(
  detected: ModelDependency[],
  edits: ReturnType<typeof dependencyEdits>,
) {
  return unique([
    ...detected.filter((item) => !edits.removed.includes(dependencyKey(item))),
    ...edits.added,
  ]);
}
export function taskModelDependencies(workflow: Workflow, prompt: ApiWorkflow) {
  const original = detectModelDependencies(workflow.template, workflow.outputNodes);
  return applyDependencyEdits(
    detectModelDependencies(prompt, workflow.outputNodes),
    dependencyEdits(original, workflow.modelDependencies),
  );
}
export function matchDependency(
  dependency: ModelDependency,
  catalog: ReturnType<typeof modelCatalog>,
) {
  const candidates = catalog.filter(
    ({ model }) =>
      model.name === dependency.name &&
      (!dependency.category || dependency.category === model.category),
  );
  return {
    entry: candidates.length === 1 ? candidates[0] : undefined,
    ambiguous: candidates.length > 1,
  };
}
