import type { ApiNode, ApiWorkflow } from '../../shared/domain';
import { canvasLinks, isCanvasNote, type CanvasNode, type CanvasWorkflow } from './canvas-workflow';
import { flattenSubgraphs } from './canvas-subgraphs';

type Widget = { name: string; kind: string; control?: boolean };
export type NodeDefinition = { widgets: Widget[]; required: string[]; output: boolean };
export type NodeDefinitions = Record<string, NodeDefinition>;

function widget(name: string, kind = 'STRING'): Widget {
  return { name, kind };
}

// 常见内置节点可离线导入；控件数量或类型不符时要求目标服务的定义。
const core: Record<string, Widget[]> = {
  CheckpointLoaderSimple: [widget('ckpt_name')],
  CLIPTextEncode: [widget('text')],
  EmptyLatentImage: [widget('width', 'INT'), widget('height', 'INT'), widget('batch_size', 'INT')],
  KSampler: [
    { name: 'seed', kind: 'INT', control: true },
    widget('steps', 'INT'),
    widget('cfg', 'FLOAT'),
    widget('sampler_name'),
    widget('scheduler'),
    widget('denoise', 'FLOAT'),
  ],
  VAELoader: [widget('vae_name')],
  VAEDecode: [],
  VAEEncode: [],
  VAEDecodeAudio: [],
  SamplerCustomAdvanced: [],
  BasicGuider: [],
  LoadImage: [widget('image')],
  SaveImage: [widget('filename_prefix')],
  ImageScale: [
    widget('upscale_method'),
    widget('width', 'INT'),
    widget('height', 'INT'),
    widget('crop'),
  ],
  PreviewImage: [],
  RandomNoise: [{ name: 'noise_seed', kind: 'INT', control: true }],
  PrimitiveStringMultiline: [widget('value')],
  PrimitiveFloat: [widget('value', 'FLOAT')],
};

// 这些内置节点使用常规标量控件。新版 H3 模板按名称保存值，可离线读取动态子项。
const namedCoreTypes = new Set([
  ...Object.keys(core),
  'SaveVideo',
  'ResolutionSelector',
  'VAEDecodeAudio',
  'KSamplerSelect',
  'BasicScheduler',
  'SamplerCustomAdvanced',
  'BasicGuider',
  'UNETLoader',
  'CLIPLoader',
  'CreateVideo',
  'ComfyMathExpression',
  'MiniMaxH3ReferenceToVideo',
  'MiniMaxH3ImageToVideo',
  'MiniMaxH3SigmaShift',
  'ModelAttentionBackend',
  'BlockSparseAttention',
  'PrimitiveInt',
  'PrimitiveBoolean',
  'LoraLoaderModelOnly',
  'ComfySwitchNode',
]);

const coreConnections: Record<string, string[]> = {
  CLIPTextEncode: ['clip'],
  KSampler: ['model', 'positive', 'negative', 'latent_image'],
  SaveImage: ['images'],
  PreviewImage: ['images'],
  ImageScale: ['image'],
  VAEDecode: ['samples', 'vae'],
  VAEEncode: ['pixels', 'vae'],
  VAEDecodeAudio: ['samples', 'vae'],
  SamplerCustomAdvanced: ['noise', 'guider', 'sampler', 'sigmas', 'latent_image'],
  BasicGuider: ['model', 'conditioning'],
};

function readNodeInputs(node: CanvasNode, definition?: NodeDefinition) {
  const named = node.widgets_values_named;
  const known =
    namedCoreTypes.has(node.type) &&
    (!record(node.properties).cnr_id || record(node.properties).cnr_id === 'comfy-core');
  if (
    known &&
    ((named && Object.keys(named).length) ||
      (!node.widgets_values && (definition || Object.hasOwn(core, node.type))))
  ) {
    const inputs: Record<string, unknown> = Object.create(null);
    for (const [name, value] of Object.entries(named ?? {})) {
      if (
        name === 'control_after_generate' ||
        (node.type === 'LoadImage' && name === 'upload') ||
        (node.type === 'PrimitiveInt' && name === 'fixed')
      )
        continue;
      if (!['string', 'number', 'boolean'].includes(typeof value))
        throw Error('需要前端处理控件 ' + name);
      inputs[name] = value;
    }
    return inputs;
  }
  const schema =
    definition?.widgets ?? (known && Object.hasOwn(core, node.type) ? core[node.type] : undefined);
  if (!schema) throw Error('缺少节点定义或控件导出规则');
  return widgetInputs(node, schema);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** /object_info 可能包含很大的模型枚举。转换缓存只保存输入次序、类型及必要的控件标志。 */
export function compactDefinitions(info: unknown): NodeDefinitions {
  const rows: [string, NodeDefinition][] = [];
  for (const [type, entry] of Object.entries(record(info))) {
    const definition = record(entry);
    if (!definition.input) continue;
    const widgets: Widget[] = [];
    const required: string[] = [];
    for (const group of ['required', 'optional']) {
      const fields = record(record(definition.input)[group]);
      const order = record(definition.input_order)[group];
      const names = new Set([
        ...(Array.isArray(order) ? order.filter((v): v is string => typeof v === 'string') : []),
        ...Object.keys(fields),
      ]);
      for (const name of names) {
        const field = fields[name];
        if (!Array.isArray(field)) continue;
        if (group === 'required') required.push(name);
        const options = record(field[1]);
        const kind = Array.isArray(field[0]) ? 'COMBO' : String(field[0]);
        if (options.forceInput || !['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'].includes(kind))
          continue;
        widgets.push({
          name,
          kind,
          control:
            Boolean(options.control_after_generate) || name === 'seed' || name === 'noise_seed',
        });
      }
    }
    rows.push([type, { widgets, required, output: definition.output_node === true }]);
  }
  return Object.fromEntries(rows);
}

function widgetInputs(node: CanvasNode, schema: Widget[]) {
  const values = node.widgets_values ?? [];
  if (!Array.isArray(values)) throw Error('使用了自定义控件存储格式');
  const inputs: Record<string, unknown> = Object.create(null);
  let index = 0;
  for (const field of schema) {
    const value: unknown = values[index++];
    const valid =
      field.kind === 'INT'
        ? Number.isSafeInteger(value)
        : field.kind === 'FLOAT'
          ? typeof value === 'number' && Number.isFinite(value)
          : field.kind === 'BOOLEAN'
            ? typeof value === 'boolean'
            : field.kind === 'COMBO'
              ? ['string', 'number', 'boolean'].includes(typeof value)
              : typeof value === 'string';
    if (!valid) throw Error('无法确定控件 ' + field.name + ' 的值');
    inputs[field.name] = value;
    if (field.control && ['fixed', 'increment', 'decrement', 'randomize'].includes(values[index]))
      index++;
  }
  // LoadImage 的上传方式是前端控件，并非 API 的输入参数。
  if (node.type === 'LoadImage' && values[index] === 'image') index++;
  if (index !== values.length) throw Error('控件顺序与定义不匹配');
  return inputs;
}

export interface ConversionResult {
  template?: ApiWorkflow;
  problems: string[];
  outputNodes: string[];
}

export function convertCanvas(
  canvas: CanvasWorkflow,
  definitions: NodeDefinitions = {},
): ConversionResult {
  try {
    const { flat, constants } = flattenSubgraphs(canvas);
    return convertNodes(flat, definitions, constants);
  } catch (error) {
    return { problems: [(error as Error).message], outputNodes: [] };
  }
}

function convertNodes(
  canvas: CanvasWorkflow,
  definitions: NodeDefinitions,
  constants: Map<string, Record<string, unknown>>,
): ConversionResult {
  const links = new Map(canvasLinks(canvas).map((link) => [link.id, link]));
  const nodes = new Map(canvas.nodes.map((node) => [String(node.id), node]));
  const entries: [string, ApiNode][] = [];
  const problems: string[] = [];
  const outputNodes: string[] = [];
  for (const node of canvas.nodes) {
    if (isCanvasNote(node.type) || node.type === 'Reroute' || node.mode === 2) continue;
    try {
      if (node.mode && node.mode !== 0) throw Error('需要前端处理旁路或执行模式');
      const definition = Object.hasOwn(definitions, node.type) ? definitions[node.type] : undefined;
      const inputs = readNodeInputs(node, definition);
      Object.assign(inputs, constants.get(String(node.id)));
      for (const [slot, port] of (node.inputs ?? []).entries()) {
        if (port.link == null) continue;
        let link = links.get(String(port.link));
        if (!link || link.target !== String(node.id) || link.input !== slot)
          throw Error('输入 ' + port.name + ' 的连线不完整');
        const visited = new Set<string>();
        while (link && nodes.get(link.source)?.type === 'Reroute') {
          if (visited.has(link.source)) throw Error('转接节点的连线形成环');
          visited.add(link.source);
          link = links.get(String(nodes.get(link.source)?.inputs?.[0]?.link));
        }
        const source = link && nodes.get(link.source);
        if (!link || !source || source.mode === 2 || isCanvasNote(source.type))
          throw Error('输入 ' + port.name + ' 缺少上游节点');
        inputs[port.name] = [link.source, link.slot];
      }
      const required = definition?.required ?? [
        ...(coreConnections[node.type] ?? []),
        ...(core[node.type] ?? []).map((field) => field.name),
      ];
      const names = Object.keys(inputs);
      const missing = required.find(
        (name) => !names.some((input) => input === name || input.startsWith(name + '.')),
      );
      if (missing) throw Error('缺少必需输入 ' + missing);
      if (definition?.output) outputNodes.push(String(node.id));
      entries.push([
        String(node.id),
        { class_type: node.type, inputs, _meta: { title: node.title || node.type } },
      ]);
    } catch (error) {
      problems.push(
        '#' + node.id + ' ' + (node.title || node.type) + ' · ' + (error as Error).message,
      );
    }
  }
  if (!entries.length && !problems.length) problems.push('画布中没有可执行节点');
  return {
    template: problems.length ? undefined : Object.fromEntries(entries),
    problems,
    outputNodes,
  };
}
