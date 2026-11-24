/** 普通工作流保留画布坐标和分组，执行模板单独保存。两种格式共用节点编号。 */
import { z } from 'zod';
import type { ApiWorkflow } from '../../shared/domain';
import { isApiWorkflow } from './template-nodes';

const id = z.union([z.string().min(1), z.number().int()]);
const pair = z.tuple([z.number(), z.number()]);
const rectangle = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const node = z.looseObject({
  id,
  type: z.string().min(1),
  title: z.string().optional(),
  pos: pair.optional(),
  mode: z.number().optional(),
  inputs: z
    .array(
      z.looseObject({
        name: z.string(),
        link: id.nullish(),
        widget: z.looseObject({ name: z.string() }).nullish(),
      }),
    )
    .nullish(),
  outputs: z.array(z.looseObject({ name: z.string().optional() })).nullish(),
  widgets_values: z.unknown().optional(),
  widgets_values_named: z.record(z.string(), z.unknown()).optional(),
});
const link = z.union([
  z.tuple([id, id, z.number().int(), id, z.number().int()]).rest(z.unknown()),
  z.looseObject({
    id,
    origin_id: id,
    origin_slot: z.number().int(),
    target_id: id,
    target_slot: z.number().int(),
  }),
]);
const graph = z.looseObject({
  nodes: z.array(node),
  links: z.array(link),
  groups: z.array(z.looseObject({ title: z.string(), bounding: rectangle })).optional(),
  inputs: z.array(z.looseObject({ name: z.string() })).optional(),
  outputs: z.array(z.looseObject({ name: z.string() })).optional(),
  inputNode: z.looseObject({ id, bounding: rectangle.optional() }).optional(),
  outputNode: z.looseObject({ id, bounding: rectangle.optional() }).optional(),
});
export const canvasSchema = graph.extend({
  definitions: z
    .looseObject({
      subgraphs: z.array(graph.extend({ id: z.string(), name: z.string().optional() })).optional(),
    })
    .optional(),
});
export type CanvasWorkflow = z.infer<typeof canvasSchema>;
export type CanvasLevel = z.infer<typeof graph>;
export type CanvasNode = z.infer<typeof node>;

export function readWorkflowFile(text: string) {
  const value: unknown = JSON.parse(text);
  if (isApiWorkflow(value) && Object.keys(value).length)
    return { kind: 'api', template: value } as const;
  const parsed = canvasSchema.safeParse(value);
  if (!parsed.success) throw new Error('请选择 ComfyUI 保存的工作流 JSON 或 API 格式 JSON。');
  const definitions = parsed.data.definitions?.subgraphs ?? [];
  if (new Set(definitions.map((def) => def.id)).size !== definitions.length)
    throw new Error('工作流中有重复的子图定义。');
  for (const level of [parsed.data, ...definitions]) {
    if (new Set(level.nodes.map((node) => String(node.id))).size !== level.nodes.length)
      throw new Error('工作流中有重复的节点编号。');
    if (new Set(canvasLinks(level).map((link) => link.id)).size !== level.links.length)
      throw new Error('工作流中有重复的连线编号。');
  }
  return { kind: 'canvas', canvas: parsed.data } as const;
}

export function canvasLinks(level: CanvasLevel) {
  return level.links.map((link) => {
    const [id, source, slot, target, input] = Array.isArray(link)
      ? link
      : [link.id, link.origin_id, link.origin_slot, link.target_id, link.target_slot];
    return {
      id: String(id),
      source: String(source),
      slot: Number(slot),
      target: String(target),
      input: Number(input),
    };
  });
}

export function isCanvasNote(type: string) {
  return type === 'Note' || type === 'MarkdownNote';
}

/** 官方导出的子图内部节点编号包含实例路径；不同实例即使共用定义也必须分别匹配。 */
export function pairedTemplateMatches(canvas: CanvasWorkflow, template: ApiWorkflow) {
  const definitions = new Map(canvas.definitions?.subgraphs?.map((def) => [def.id, def]));
  const matched = new Set<string>();
  function matchesLevel(level: CanvasLevel, prefix: string, ancestors: Set<string>): boolean {
    const wires = new Map(canvasLinks(level).map((link) => [link.id, link]));
    const nodes = new Map(level.nodes.map((node) => [String(node.id), node]));
    for (const node of level.nodes) {
      if (node.mode === 2 || node.mode === 4 || isCanvasNote(node.type)) continue;
      const id = prefix + node.id;
      const child = definitions.get(node.type);
      if (child) {
        if (
          ancestors.has(child.id) ||
          !matchesLevel(child, id + ':', new Set([...ancestors, child.id]))
        )
          return false;
        continue;
      }
      const api = Object.hasOwn(template, id) ? template[id] : undefined;
      if (!api) {
        if (/saveimage|savevideo|videocombine|saveaudio/i.test(node.type)) return false;
        continue;
      }
      if (api.class_type !== node.type) return false;
      matched.add(id);
      for (const port of node.inputs ?? []) {
        if (port.link == null) continue;
        const wire = wires.get(String(port.link));
        if (!wire) return false;
        const source = prefix + wire.source;
        // 子图和前端虚拟节点的边界由 ComfyUI 在导出时展开，直接连线则应完全吻合。
        if (!Object.hasOwn(template, source)) {
          const upstream = nodes.get(wire.source);
          // 缺失的子图或虚拟节点可被展开；普通核心加载、运算节点必须存在。
          if (
            upstream &&
            !upstream.mode &&
            /^(LoadImage|ImageScale|KSampler|CLIPTextEncode|CheckpointLoaderSimple|VAEDecode|VAEEncode|UNETLoader)$/.test(
              upstream.type,
            )
          )
            return false;
          continue;
        }
        const value = api.inputs[port.name];
        if (!Array.isArray(value) || value[0] !== source || value[1] !== wire.slot) return false;
      }
    }
    return true;
  }
  return (
    matchesLevel(canvas, '', new Set()) &&
    matched.size > 0 &&
    matched.size === Object.keys(template).length &&
    Object.values(template).every((node) =>
      Object.values(node.inputs).every(
        (value) =>
          !Array.isArray(value) ||
          value.length !== 2 ||
          typeof value[0] !== 'string' ||
          !Number.isInteger(value[1]) ||
          Object.hasOwn(template, value[0]),
      ),
    )
  );
}
