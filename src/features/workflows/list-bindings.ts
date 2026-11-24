/**
 * 可变数组绑定的识别与展开。
 *
 * ComfyUI 新版节点用 "组名.前缀{n}" 形式的动态输入接收任意数量的素材，
 * 每个槽位各连一个加载节点。导出的 API JSON 只包含导出那一刻的槽位数，
 * 因此提交时需要按实际素材数量重建槽位和加载节点，而不是逐个绑定固定槽位。
 */
import { assert, type ApiWorkflow, type ListBinding, type Mapping } from '../../shared/domain';

const LOADER_KINDS: { pattern: RegExp; mediaKind: ListBinding['mediaKind']; input: string }[] = [
  { pattern: /^LoadImage(?:$|[A-Z_ (])/i, mediaKind: 'image', input: 'image' },
  { pattern: /^LoadAudio/i, mediaKind: 'audio', input: 'audio' },
  { pattern: /^VHS_LoadVideo/i, mediaKind: 'video', input: 'video' },
  { pattern: /^LoadVideo/i, mediaKind: 'video', input: 'file' },
];

export const LIST_SOURCE_BY_KIND: Record<ListBinding['mediaKind'], string> = {
  image: 'referenceImages',
  audio: 'referenceAudios',
  video: 'referenceVideos',
};

type NodeLink = [string, number];

export function isNodeLink(template: ApiWorkflow, value: unknown): value is NodeLink {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    Number.isInteger(value[1]) &&
    Object.hasOwn(template, value[0])
  );
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把 ref_images.ref_image_{n} 转为匹配槽位输入名的正则，捕获序号。 */
function slotPattern(inputPattern: string) {
  const [prefix, suffix = ''] = inputPattern.split('{n}');
  return new RegExp(`^${escapeRegExp(prefix)}(\\d+)${escapeRegExp(suffix)}$`);
}

export function slotInputName(
  binding: Pick<ListBinding, 'inputPattern' | 'startIndex'>,
  index: number,
) {
  return binding.inputPattern.replace('{n}', String(binding.startIndex + index));
}

function loaderKind(classType: string) {
  return LOADER_KINDS.find((kind) => kind.pattern.test(classType));
}

/** 导出时留下的槽位：输入名、连接的加载节点及输出口序号。 */
export function existingSlots(template: ApiWorkflow, binding: ListBinding) {
  const node = template[binding.nodeId];
  const matcher = slotPattern(binding.inputPattern);
  const slots: { input: string; index: number; loaderId?: string; outputIndex: number }[] = [];
  for (const [input, value] of Object.entries(node?.inputs ?? {})) {
    const match = matcher.exec(input);
    if (!match) continue;
    const link = isNodeLink(template, value) ? value : undefined;
    slots.push({
      input,
      index: Number(match[1]),
      loaderId: link?.[0],
      outputIndex: link?.[1] ?? 0,
    });
  }
  return slots.sort((left, right) => left.index - right.index);
}

/**
 * 识别模板中的可变素材输入组：同一节点上 "前缀 + 数字" 的输入，且都连到同类加载节点。
 * 组名带 "." 的动态输入即使只有一个槽位也识别；普通命名至少需要两个连续槽位，避免误判。
 */
export function detectListBindings(template: ApiWorkflow): ListBinding[] {
  const found: ListBinding[] = [];
  for (const [nodeId, node] of Object.entries(template)) {
    const groups = new Map<string, { index: number; loaderId: string }[]>();
    for (const [input, value] of Object.entries(node.inputs ?? {})) {
      const match = /^(.*?)(\d+)(\D*)$/.exec(input);
      if (!match || !isNodeLink(template, value)) continue;
      const pattern = `${match[1]}{n}${match[3]}`;
      const slots = groups.get(pattern) ?? [];
      slots.push({ index: Number(match[2]), loaderId: value[0] });
      groups.set(pattern, slots);
    }
    for (const [inputPattern, slots] of groups) {
      const kinds = slots.map((slot) => loaderKind(template[slot.loaderId].class_type));
      const kind = kinds[0];
      if (!kind || kinds.some((other) => other !== kind)) continue;
      if (!inputPattern.includes('.') && slots.length < 2) continue;
      slots.sort((left, right) => left.index - right.index);
      const loaderId = slots[0].loaderId;
      const loaderInputs = Object.keys(template[loaderId].inputs);
      found.push({
        source: LIST_SOURCE_BY_KIND[kind.mediaKind],
        mediaKind: kind.mediaKind,
        nodeId,
        inputPattern,
        startIndex: Math.min(slots[0].index, 1),
        loader: {
          nodeId: loaderId,
          input: loaderInputs.includes(kind.input) ? kind.input : loaderInputs[0],
        },
        required: false,
      });
    }
  }
  return found;
}

/** 列表绑定接管的节点和输入，单值绑定不能再指向它们，否则展开后目标已不存在。 */
export function listBindingTargets(template: ApiWorkflow, bindings: ListBinding[]) {
  const loaderIds = new Set<string>();
  const inputs = new Set<string>();
  for (const binding of bindings) {
    loaderIds.add(binding.loader.nodeId);
    for (const slot of existingSlots(template, binding)) {
      inputs.add(`${binding.nodeId}\u0000${slot.input}`);
      if (slot.loaderId) loaderIds.add(slot.loaderId);
    }
  }
  return {
    covers: (mapping: Pick<Mapping, 'nodeId' | 'input'>) =>
      loaderIds.has(mapping.nodeId) || inputs.has(`${mapping.nodeId}\u0000${mapping.input}`),
  };
}

export function validateListBinding(template: ApiWorkflow, binding: ListBinding) {
  const node = template[binding.nodeId];
  assert(node, 'INVALID_MAPPING', `列表绑定的节点 ${binding.nodeId} 不存在。`);
  assert(
    binding.inputPattern.split('{n}').length === 2,
    'INVALID_MAPPING',
    '列表输入名必须包含一个 {n} 序号占位。',
  );
  assert(
    Number.isInteger(binding.startIndex) && binding.startIndex >= 0,
    'INVALID_MAPPING',
    '列表起始序号必须为非负整数。',
  );
  const loader = template[binding.loader.nodeId];
  assert(
    loader && Object.hasOwn(loader.inputs, binding.loader.input),
    'INVALID_MAPPING',
    `加载节点 ${binding.loader.nodeId} 的输入 ${binding.loader.input} 不存在。`,
  );
}

/**
 * 在已复制的工作流上按实际素材重建槽位。
 * 新节点 ID 使用 "加载节点ID_n" 并避开已有 ID；不使用冒号，ComfyUI 用冒号表示子图节点。
 */
export function expandListBinding(output: ApiWorkflow, binding: ListBinding, items: unknown) {
  validateListBinding(output, binding);
  const values = (Array.isArray(items) ? items : []).filter(
    (item) => typeof item === 'string' && item.trim(),
  ) as string[];
  assert(values.length || !binding.required, 'MISSING_INPUT', `缺少必需参数：${binding.source}`);
  const consumer = output[binding.nodeId];
  const loaderTemplate = structuredClone(output[binding.loader.nodeId]);
  const slots = existingSlots(output, binding);
  const outputIndex = slots[0]?.outputIndex ?? 0;
  const staleLoaders = new Set(slots.flatMap((slot) => (slot.loaderId ? [slot.loaderId] : [])));
  staleLoaders.add(binding.loader.nodeId);
  for (const slot of slots) delete consumer.inputs[slot.input];
  removeUnreferencedNodes(output, staleLoaders);
  values.forEach((value, index) => {
    let loaderId = `${binding.loader.nodeId}_${index}`;
    while (output[loaderId]) loaderId += '_';
    const loader = structuredClone(loaderTemplate);
    loader.inputs[binding.loader.input] = value;
    output[loaderId] = loader;
    consumer.inputs[slotInputName(binding, index)] = [loaderId, outputIndex];
  });
}

/** 只删除已没有任何连线指向的旧加载节点，同一加载节点若还供其他节点使用则保留。 */
function removeUnreferencedNodes(output: ApiWorkflow, candidates: Set<string>) {
  const referenced = new Set<string>();
  for (const node of Object.values(output))
    for (const value of Object.values(node.inputs))
      if (isNodeLink(output, value)) referenced.add(value[0]);
  for (const id of candidates) if (!referenced.has(id)) delete output[id];
}
