/** H3 工具的模式、素材与参数规则供页面和后台共用，后台在实际提交前再次校验。 */
import {
  assert,
  type Mode,
  type Settings,
  type VideoSpec,
  type Workflow,
} from '../../shared/domain';
import { assertMode } from '../../shared/generation-modes';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import type { H3ToolInput, ToolMedia, ToolMediaKind } from './types';
import { beatsIssue } from '../storyboard/shot-beats';
import { toolGenerationInput } from './shot-selection';
import { adoptedBoardVersions, toolFrame } from './storyboard-state';

/** H3 工具允许的画面比例、分辨率、时长和素材数量；后台校验与外部 agent 的能力说明共用。 */
export const H3_TOOL_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;
export const H3_TOOL_RESOLUTIONS = ['480p', '720p'] as const;
export const H3_TOOL_SECONDS = { min: 1, max: 15 } as const;
export const H3_TOOL_REFERENCE_LIMITS = { image: 9, video: 3, audio: 3 } as const;

export function validateToolMediaCounts(kinds: ToolMedia['kind'][]) {
  for (const kind of ['image', 'video', 'audio'] as const) {
    const limit = H3_TOOL_REFERENCE_LIMITS[kind];
    assert(
      kinds.filter((item) => item === kind).length <= limit,
      'REFERENCE_LIMIT',
      `H3 最多支持 ${limit} ${kind === 'image' ? '张参考图片' : kind === 'video' ? '条参考视频' : '条参考音频'}。`,
    );
  }
}

export function resolveH3Workflow(
  settings: Pick<Settings, 'workflows' | 'generationDefaults'>,
  mode: Mode,
) {
  const candidates = settings.workflows.filter(
    (workflow) =>
      workflow.enabled &&
      workflow.outputType === 'video' &&
      workflow.modes.includes(mode) &&
      (workflow.promptAdapterId === BUILTIN_ADAPTER_IDS.h3 ||
        Object.values(workflow.template).some((node) => /minimax.*h3/i.test(node.class_type))),
  );
  const defaults = settings.generationDefaults;
  const modeTarget = defaults?.videoGenerationByMode?.[mode];
  const target = defaults?.videoGeneration;
  const preferredIds = [
    modeTarget?.source === 'workflow' ? modeTarget.workflowId : undefined,
    defaults?.videoWorkflowIdsByMode?.[mode],
    target?.source === 'workflow' ? target.workflowId : undefined,
    defaults?.videoWorkflowId,
  ];
  return (
    preferredIds.map((id) => candidates.find((workflow) => workflow.id === id)).find(Boolean) ??
    candidates[0]
  );
}

export function activeToolMedia(input: H3ToolInput): ToolMedia[] {
  if (input.mode === 'T2VA') return [];
  if (input.mode === 'Reference')
    return [
      ...input.references,
      ...adoptedBoardVersions(input).map(({ version }) => ({
        fileId: version.fileId,
        name: version.name,
        kind: 'image' as const,
      })),
    ];
  const firstFrame = toolFrame(input, 'first');
  const lastFrame = toolFrame(input, 'last');
  return [
    ...(['I2VA', 'FL2VA'].includes(input.mode) && firstFrame ? [firstFrame] : []),
    ...(['L2VA', 'FL2VA'].includes(input.mode) && lastFrame ? [lastFrame] : []),
  ];
}

export function validateH3Input(input: H3ToolInput) {
  assertMode(input.mode);
  assert(input.prompt.trim(), 'EMPTY_PROMPT', '请先填写提示词。');
  const generated = toolGenerationInput(input);
  // 已采用的分镜图由用户决定是否继续使用；内容或素材变化不阻止视频生成。
  input = generated;
  if (input.shots?.length) {
    const issue = beatsIssue(input.shots, input.seconds);
    assert(!issue, 'INVALID_SHOT_TIMELINE', issue);
    assert(
      input.shots.every(
        (shot) => Number.isFinite(shot.start) && Number.isFinite(shot.end) && shot.text.trim(),
      ),
      'INVALID_SHOT_TIMELINE',
      '请填写每个镜头的描述和有效时间。',
    );
  }
  assert(
    Number.isFinite(input.seconds) &&
      input.seconds >= H3_TOOL_SECONDS.min &&
      input.seconds <= H3_TOOL_SECONDS.max,
    'INVALID_DURATION',
    `H3 生成时长应为 ${H3_TOOL_SECONDS.min}～${H3_TOOL_SECONDS.max} 秒。`,
  );
  assert(
    (H3_TOOL_RESOLUTIONS as readonly string[]).includes(input.resolution),
    'UNSUPPORTED_RESOLUTION',
    '请选择支持的生成分辨率。',
  );
  assert(
    (H3_TOOL_ASPECT_RATIOS as readonly string[]).includes(input.aspectRatio),
    'INVALID_SPEC',
    '请选择支持的画面比例。',
  );
  assert(
    Number.isSafeInteger(input.seed) && input.seed >= -1 && input.seed <= 2147483647,
    'INVALID_SEED',
    '随机种子应为 -1（随机）或 0～2147483647 的整数。',
  );
  if (['I2VA', 'FL2VA'].includes(input.mode))
    assert(toolFrame(input, 'first')?.kind === 'image', 'MISSING_INPUT', '请选择首帧图片。');
  if (['L2VA', 'FL2VA'].includes(input.mode))
    assert(toolFrame(input, 'last')?.kind === 'image', 'MISSING_INPUT', '请选择尾帧图片。');
  const media = activeToolMedia(input);
  if (input.mode === 'Reference')
    assert(media.length > 0, 'MISSING_INPUT', '请至少选择一份参考素材。');
  validateToolMediaCounts(media.map((item) => item.kind));
}

export function toolResolutions(workflow?: Workflow) {
  const mappings =
    workflow?.mappings.filter(
      (mapping) => mapping.source === 'resolution' && mapping.transform === 'resolutionMap',
    ) ?? [];
  return H3_TOOL_RESOLUTIONS.filter((resolution) =>
    mappings.every((mapping) =>
      mapping.resolutionValues?.some((value) => value.resolution === resolution),
    ),
  );
}

export function validateToolWorkflow(input: H3ToolInput, workflow: Workflow) {
  const hasSource = (source: string) =>
    workflow.mappings.some((mapping) => mapping.source === source);
  assert(
    (hasSource('width') && hasSource('height')) ||
      (hasSource('resolution') && hasSource('aspectRatio')),
    'MISSING_BINDING',
    'H3 生成配置缺少尺寸绑定，请在 ComfyUI 中绑定宽高，或分辨率和画面比例。',
  );
  assert(
    input.seconds >= (workflow.minSeconds ?? 1) &&
      input.seconds <= workflow.maxSeconds &&
      (!workflow.durationOptions.length || workflow.durationOptions.includes(input.seconds)),
    'INVALID_DURATION',
    '当前模式的生成配置不支持所选时长，请调整时长。',
  );
  assert(
    toolResolutions(workflow).includes(input.resolution as '480p' | '720p'),
    'UNSUPPORTED_RESOLUTION',
    '当前模式不支持所选分辨率。',
  );
  const requiredSources = ['prompt', 'durationSeconds'];
  for (const source of requiredSources)
    assert(
      workflow.mappings.some((mapping) => mapping.source === source),
      'MISSING_BINDING',
      `H3 生成配置缺少 ${source === 'prompt' ? '提示词' : '时长'}绑定，请在 ComfyUI 中完善。`,
    );
  for (const kind of ['image', 'video', 'audio'] as ToolMediaKind[]) {
    const count = activeToolMedia(input).filter((item) => item.kind === kind).length;
    if (!count) continue;
    const source =
      kind === 'image'
        ? 'referenceImages'
        : kind === 'video'
          ? 'referenceVideos'
          : 'referenceAudios';
    const hasList = workflow.listBindings?.some(
      (binding) => binding.source === source && binding.mediaKind === kind,
    );
    const frameBound =
      kind === 'image' &&
      input.mode !== 'Reference' &&
      (!['I2VA', 'FL2VA'].includes(input.mode) ||
        workflow.mappings.some((mapping) => mapping.source === 'firstFrame')) &&
      (!['L2VA', 'FL2VA'].includes(input.mode) ||
        workflow.mappings.some((mapping) => mapping.source === 'lastFrame'));
    const slotsBound = Array.from({ length: count }, (_, index) => index).every((index) =>
      workflow.mappings.some(
        (mapping) => mapping.source === source && mapping.referenceIndex === index,
      ),
    );
    assert(
      hasList || frameBound || slotsBound,
      'MISSING_BINDING',
      `当前模式未绑定所选${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '音频'}输入，请在 ComfyUI 中完善 H3 配置。`,
    );
    if (kind === 'image')
      assert(
        count <= workflow.maxReferences,
        'REFERENCE_LIMIT',
        '当前模式配置支持的图片数量不足。',
      );
  }
}

export function toolVideoSpec(
  input: H3ToolInput,
  workflow: Pick<Workflow, 'widthMultiple' | 'heightMultiple'>,
): VideoSpec {
  const ratio = input.aspectRatio.split(':').map(Number);
  const shortEdge = input.resolution === '480p' ? 480 : 720;
  const width = shortEdge * Math.max(1, ratio[0] / ratio[1]);
  const height = shortEdge * Math.max(1, ratio[1] / ratio[0]);
  const widthMultiple = workflow.widthMultiple ?? 16;
  const heightMultiple = workflow.heightMultiple ?? 16;
  return {
    aspectRatio: input.aspectRatio,
    resolution: input.resolution,
    width: Math.round(width / widthMultiple) * widthMultiple,
    height: Math.round(height / heightMultiple) * heightMultiple,
    fps: 24,
    targetSeconds: input.seconds,
  };
}

export function toolMediaParameters(
  input: H3ToolInput,
  media: ToolMedia[],
  names: string[],
  imageTask = false,
) {
  return {
    referenceImages: names.filter((_, index) => media[index].kind === 'image'),
    referenceVideos: names.filter((_, index) => media[index].kind === 'video'),
    referenceAudios: names.filter((_, index) => media[index].kind === 'audio'),
    firstFrame: imageTask || ['I2VA', 'FL2VA'].includes(input.mode) ? names[0] : undefined,
    lastFrame: imageTask
      ? names.at(-1)
      : input.mode === 'L2VA'
        ? names[0]
        : input.mode === 'FL2VA'
          ? names[1]
          : undefined,
  };
}
