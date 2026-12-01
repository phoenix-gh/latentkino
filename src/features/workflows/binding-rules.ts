/**
 * 工作流绑定的共享规则：统一参数目录、生成方式需要哪些输入，以及参考图槽位能否接收。
 * 编辑器提示、AI 绑定过滤和任务提交校验都从这里取规则，避免各处各写一份。
 */
import type { Mode, Workflow } from '../../shared/domain';

export const BINDING_SOURCES = [
  'generationMode',
  'prompt',
  'aspectRatio',
  'resolution',
  'width',
  'height',
  'durationSeconds',
  'fps',
  'seed',
  'negativePrompt',
  'lyrics',
  'firstFrame',
  'lastFrame',
  'referenceImages',
] as const;

export type BindingSource = (typeof BINDING_SOURCES)[number];

export interface BindingSourceInfo {
  source: BindingSource;
  label: string;
  hint: string;
  group: 'content' | 'spec' | 'image' | 'advanced';
}

export const BINDING_SOURCE_INFO: BindingSourceInfo[] = [
  { source: 'prompt', label: '提示词', hint: '本次提交语言的最终提示词', group: 'content' },
  {
    source: 'negativePrompt',
    label: '负面提示词',
    hint: '音乐制作可填写需要排除的元素（如 vocals），其他场景默认为空',
    group: 'content',
  },
  {
    source: 'lyrics',
    label: '歌词',
    hint: '音乐工作流（如 ACE-Step）使用；纯背景音乐可留空或填 [instrumental]',
    group: 'content',
  },
  { source: 'aspectRatio', label: '画面比例', hint: '如 16:9 的文本', group: 'spec' },
  {
    source: 'resolution',
    label: '分辨率档位',
    hint: '480p / 720p / 1080p / 2k / 4k；连到 megapixels 等数值输入时用“分辨率映射”',
    group: 'spec',
  },
  { source: 'width', label: '宽度', hint: '像素', group: 'spec' },
  { source: 'height', label: '高度', hint: '像素', group: 'spec' },
  { source: 'durationSeconds', label: '时长', hint: '秒；帧数输入选“秒 → 帧数”', group: 'spec' },
  { source: 'fps', label: '帧率', hint: '视频帧率', group: 'spec' },
  {
    source: 'seed',
    label: '随机种子',
    hint: '每次提交随机生成；不绑定时自动填入工作流里的 seed / noise_seed',
    group: 'spec',
  },
  { source: 'firstFrame', label: '首帧图片', hint: '首帧类生成方式使用', group: 'image' },
  { source: 'lastFrame', label: '尾帧图片', hint: '尾帧类生成方式使用', group: 'image' },
  {
    source: 'referenceImages',
    label: '参考图（按序号）',
    hint: '固定槽位；数量可变时用下方的参考素材列表',
    group: 'image',
  },
  {
    source: 'generationMode',
    label: '生成方式',
    hint: 'T2VA / I2VA 等方式字符串',
    group: 'advanced',
  },
];

export function bindingSourceLabel(source: string) {
  return BINDING_SOURCE_INFO.find((info) => info.source === source)?.label ?? source;
}

/** 每种生成方式至少需要绑定的统一参数；参考图既可按序号绑定，也可由列表绑定提供。 */
const MODE_INPUTS: Record<Mode, BindingSource[]> = {
  T2VA: ['prompt'],
  I2VA: ['prompt', 'firstFrame'],
  FL2VA: ['prompt', 'firstFrame', 'lastFrame'],
  L2VA: ['prompt', 'lastFrame'],
  Reference: ['prompt', 'referenceImages'],
};

type BindingView = Pick<Workflow, 'outputType' | 'modes' | 'mappings' | 'listBindings'>;

/** 当前勾选的生成方式中需要此参数的方式；图片工作流只要求提示词。 */
export function modesRequiring(workflow: Pick<Workflow, 'outputType' | 'modes'>, source: string) {
  if (workflow.outputType === 'image') return source === 'prompt' ? ['图片'] : [];
  if (workflow.outputType === 'audio') return source === 'prompt' ? ['语音'] : [];
  return workflow.modes.filter((mode) => (MODE_INPUTS[mode] as string[]).includes(source));
}

export function isBound(workflow: BindingView, source: string) {
  return (
    workflow.mappings.some(
      (mapping) => mapping.source === source && mapping.nodeId && mapping.input,
    ) || (workflow.listBindings ?? []).some((binding) => binding.source === source)
  );
}

/** 列出当前勾选的生成方式还缺哪些绑定；只作提示，不阻止保存。 */
export function bindingGaps(workflow: BindingView): string[] {
  const gaps: string[] = [];
  for (const info of BINDING_SOURCE_INFO) {
    const modes = modesRequiring(workflow, info.source);
    if (modes.length && !isBound(workflow, info.source))
      gaps.push(`${modes.join('、')} 需要绑定${info.label}。`);
  }
  return gaps;
}

/**
 * 第 slot 张参考图能否写入工作流：有参考图列表绑定时任意数量都可接收，
 * 否则需要对应序号的单值绑定，首张可由首帧、末张可由尾帧接收。
 */
export function acceptsReferenceSlot(
  workflow: Pick<Workflow, 'mappings' | 'listBindings'>,
  slot: number,
  referenceCount: number,
) {
  if ((workflow.listBindings ?? []).some((binding) => binding.source === 'referenceImages'))
    return true;
  return workflow.mappings.some(
    (mapping) =>
      (mapping.source === 'referenceImages' && (mapping.referenceIndex ?? 0) === slot) ||
      (mapping.source === 'firstFrame' && slot === 0) ||
      (mapping.source === 'lastFrame' && slot === referenceCount - 1),
  );
}
