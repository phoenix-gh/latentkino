import {
  assert,
  type ApiWorkflow,
  type ExposedWorkflowParam,
  type ListBinding,
  type Mapping,
} from '../../shared/domain';

export function exposedParamKey(paramId: string) {
  return `exposed:${paramId}`;
}
import { expandListBinding } from './list-bindings';
import { VIDEO_RESOLUTION_VALUES, videoResolutionLabel } from '../../shared/video-resolution';

/** 分辨率映射至少要有一个档位；档位不能重复，值必须可写入工作流。 */
export function validateResolutionMapping(mapping: Mapping, targetValue: unknown) {
  if (mapping.transform !== 'resolutionMap') return;
  assert(mapping.source === 'resolution', 'INVALID_MAPPING', '分辨率映射仅适用于分辨率档位参数。');
  assert(
    typeof targetValue === 'number' || typeof targetValue === 'string',
    'INVALID_MAPPING',
    '分辨率映射只能写入数值或文本输入，不能替换节点连线。',
  );
  const rows = mapping.resolutionValues;
  assert(
    Array.isArray(rows) && rows.length > 0,
    'INVALID_MAPPING',
    '请至少填写一个档位的分辨率映射。',
  );
  const seen = new Set<string>();
  for (const row of rows) {
    assert(
      row && VIDEO_RESOLUTION_VALUES.includes(row.resolution) && !seen.has(row.resolution),
      'INVALID_MAPPING',
      '分辨率映射的档位无效或重复。',
    );
    assert(
      typeof row.value === 'string'
        ? row.value.trim().length > 0
        : typeof row.value === 'number' && Number.isFinite(row.value),
      'INVALID_MAPPING',
      `请填写 ${videoResolutionLabel(row.resolution)} 的有效工作流值。`,
    );
    // 切换目标节点后，旧映射可能仍是原来的类型；保存和提交都要拦下，避免节点执行时才报错。
    assert(
      typeof row.value === typeof targetValue,
      'INVALID_MAPPING',
      `${videoResolutionLabel(row.resolution)} 的工作流值应为${typeof targetValue === 'number' ? '数字' : '文本'}，请核对分辨率映射。`,
    );
    seen.add(row.resolution);
  }
}
export function validateAspectRatioMapping(mapping: Mapping) {
  if (mapping.transform !== 'aspectRatioMap') return;
  assert(mapping.source === 'aspectRatio', 'INVALID_MAPPING', '比例值映射仅适用于视频比例参数。');
  const rows = mapping.aspectRatioValues;
  assert(Array.isArray(rows) && rows.length > 0, 'INVALID_MAPPING', '请至少填写一项比例值映射。');
  const seen = new Set<string>();
  for (const row of rows) {
    assert(
      row &&
        typeof row.ratio === 'string' &&
        /^([1-9]\d*):([1-9]\d*)$/.test(row.ratio) &&
        !seen.has(row.ratio),
      'INVALID_MAPPING',
      '比例必须为 16:9 等格式，且不可重复。',
    );
    assert(
      typeof row.value === 'string'
        ? row.value.trim().length > 0
        : typeof row.value === 'number' && Number.isFinite(row.value),
      'INVALID_MAPPING',
      '请填写有效的工作流比例值。',
    );
    seen.add(row.ratio);
  }
}
export function compileWorkflow(
  workflow: {
    template: ApiWorkflow;
    mappings: Mapping[];
    listBindings?: ListBinding[];
    exposedParams?: ExposedWorkflowParam[];
  },
  params: Record<string, unknown>,
): ApiWorkflow {
  const output = structuredClone(workflow.template);
  assert(
    output && typeof output === 'object' && !Array.isArray(output) && !('nodes' in output),
    'INVALID_WORKFLOW',
    '请导入 ComfyUI API 格式工作流。',
  );
  // 先按实际素材数量重建列表槽位，再写入单值参数；单值绑定不允许指向列表接管的节点。
  for (const binding of workflow.listBindings ?? [])
    expandListBinding(output, binding, params[binding.source]);
  const emptyMediaNodes = new Set<string>();
  const suppliedMediaNodes = new Set<string>();
  for (const mapping of workflow.mappings) {
    const node = output[mapping.nodeId];
    assert(
      node && Object.hasOwn(node.inputs, mapping.input),
      'INVALID_MAPPING',
      `节点 ${mapping.nodeId} 的输入 ${mapping.input} 不存在。`,
    );
    validateAspectRatioMapping(mapping);
    validateResolutionMapping(mapping, node.inputs[mapping.input]);
    let value = params[mapping.source] ?? mapping.defaultValue;
    if (mapping.referenceIndex !== undefined)
      value = (value as unknown[] | undefined)?.[mapping.referenceIndex];
    const media = [
      'firstFrame',
      'lastFrame',
      'referenceImages',
      'referenceVideos',
      'referenceAudios',
    ].includes(mapping.source);
    const missing =
      value === undefined ||
      value === null ||
      value === '' ||
      (media &&
        ((Array.isArray(value) && value.length === 0) ||
          (typeof value === 'string' && !value.trim())));
    if (missing) {
      assert(!mapping.required, 'MISSING_INPUT', `缺少必需参数：${mapping.source}`);
      if (media) {
        // 未选择的可选素材必须断开，不能沿用导出模板里的旧图片、视频或音频。
        if (/^(?:LoadImage(?:$|[A-Z_ (])|LoadAudio|LoadVideo|VHS_LoadVideo)/i.test(node.class_type))
          emptyMediaNodes.add(mapping.nodeId);
        else delete node.inputs[mapping.input];
      }
      continue;
    }
    if (media) suppliedMediaNodes.add(mapping.nodeId);
    if (mapping.transform === 'secondsToFrames')
      value =
        Math.round((Number(value) * Number(params.fps ?? 24)) / (mapping.multiplier ?? 1)) *
          (mapping.multiplier ?? 1) +
        (mapping.offset ?? 0);
    if (mapping.transform === 'aspectRatioMap') {
      const matched = mapping.aspectRatioValues!.find((row) => row.ratio === String(value));
      assert(
        matched,
        'MISSING_ASPECT_RATIO_MAPPING',
        `视频比例 ${String(value)} 未配置工作流对应值，请在工作流参数绑定中补充比例值映射。`,
      );
      value = matched.value;
    }
    if (mapping.transform === 'resolutionMap') {
      const matched = mapping.resolutionValues!.find((row) => row.resolution === String(value));
      assert(
        matched,
        'UNSUPPORTED_RESOLUTION',
        `此工作流没有配置 ${videoResolutionLabel(String(value))} 档位，请换一个档位或在工作流参数绑定中补充分辨率映射。`,
      );
      value = matched.value;
    }
    node.inputs[mapping.input] = value;
  }
  for (const exposed of workflow.exposedParams ?? []) {
    const rawValue = params[exposedParamKey(exposed.id)];
    if (rawValue === undefined || rawValue === null || rawValue === '') continue;
    const node = output[exposed.nodeId];
    if (!node || !Object.hasOwn(node.inputs, exposed.input)) continue;
    const existing = node.inputs[exposed.input];
    if (
      Array.isArray(existing) &&
      existing.length === 2 &&
      typeof existing[0] === 'string' &&
      Number.isInteger(existing[1])
    ) {
      continue;
    }
    if (exposed.type === 'number') {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) continue;
      node.inputs[exposed.input] = numeric;
    } else if (exposed.type === 'boolean') {
      node.inputs[exposed.input] = Boolean(rawValue);
    } else {
      node.inputs[exposed.input] = String(rawValue);
    }
  }
  applyUnboundSeed(output, workflow.mappings, params.seed);
  for (const id of suppliedMediaNodes) emptyMediaNodes.delete(id);
  for (const id of emptyMediaNodes) delete output[id];
  for (const node of Object.values(output))
    for (const [input, value] of Object.entries(node.inputs)) {
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'string' &&
        Number.isInteger(value[1]) &&
        emptyMediaNodes.has(value[0])
      )
        delete node.inputs[input];
    }
  return output;
}
/** ComfyUI 采样节点常见的种子输入名，例如 KSampler 的 seed、RandomNoise 的 noise_seed。 */
const SEED_INPUT = /^(noise_)?seed$/i;

/**
 * 没有手动绑定随机种子时，把本次任务的种子写进模板里所有写死的种子输入。
 * ComfyUI 对输入完全相同的节点直接复用缓存，种子不变就不会重新生成；
 * 已经手动绑定的以绑定为准，连到其他节点的种子输入不改。
 */
function applyUnboundSeed(output: ApiWorkflow, mappings: Mapping[], seed: unknown) {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return;
  if (mappings.some((mapping) => mapping.source === 'seed')) return;
  for (const [nodeId, node] of Object.entries(output)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (
        SEED_INPUT.test(input) &&
        typeof value === 'number' &&
        !mappings.some((mapping) => mapping.nodeId === nodeId && mapping.input === input)
      )
        node.inputs[input] = seed;
    }
  }
}

export function planDurations(
  seconds: number,
  caps: { maxSeconds: number; minSeconds?: number; durationOptions?: number[] },
): number[] {
  assert(
    Number.isFinite(seconds) && seconds > 0 && caps.maxSeconds > 0,
    'INVALID_DURATION',
    '请设置合法的目标时长与工作流时长限制。',
  );
  const options = (caps.durationOptions ?? [])
    .filter((x) => x > 0 && x <= caps.maxSeconds)
    .sort((a, b) => a - b);
  const result: number[] = [];
  let remaining = seconds;
  while (remaining > 0.001) {
    assert(result.length < 1000, 'INVALID_DURATION');
    let part = Math.min(remaining, caps.maxSeconds);
    if (options.length) part = options.find((x) => x >= part) ?? options[options.length - 1];
    else part = Math.max(part, caps.minSeconds ?? 1);
    result.push(Math.round(part * 1000) / 1000);
    remaining -= part;
  }
  return result;
}
