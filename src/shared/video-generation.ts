import {
  assert,
  type Mode,
  type ModelConfig,
  type Provider,
  type Settings,
  type VideoGenerationTarget,
  type VideoSpec,
  type Workflow,
} from './domain';
import { supportsModelCapability } from './model-capabilities';
import { VIDEO_RESOLUTIONS, videoResolutionLabel } from './video-resolution';

export const DEFAULT_VIDEO_MODES: Mode[] = ['T2VA', 'I2VA'];
export const DEFAULT_VIDEO_SIZES = ['1280x720', '720x1280'];
export const DEFAULT_VIDEO_DURATIONS = [4, 8, 12];

export type VideoTargetSettings = Pick<Settings, 'workflows'> &
  Partial<Pick<Settings, 'providers'>>;

export interface ResolvedVideoTarget {
  target: VideoGenerationTarget;
  workflow?: Workflow;
  provider?: Provider;
  model?: ModelConfig;
  name: string;
  modes: Mode[];
  maxSeconds: number;
  minSeconds: number;
  durationOptions: number[];
  maxReferences: number;
}

export function videoModelModes(model: ModelConfig): Mode[] {
  return model.videoOptions?.modes ?? DEFAULT_VIDEO_MODES;
}

export function videoModelSizes(model: ModelConfig): string[] {
  return model.videoOptions?.sizes ?? DEFAULT_VIDEO_SIZES;
}

export function videoModelDurationOptions(model: ModelConfig): number[] {
  return model.videoOptions?.durationOptions ?? DEFAULT_VIDEO_DURATIONS;
}

export function videoModelTimeoutMs(model: ModelConfig): number {
  return model.videoOptions?.timeoutMs ?? 120000;
}

export function videoModelChoices(settings: Pick<Settings, 'providers'>) {
  return settings.providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => supportsModelCapability(model, 'video') && model.model.trim())
        .map((model) => ({ provider, model })),
    );
}

/** 选择器使用带来源的键，避免工作流与不同提供商恰好使用相同编号。 */
export function videoTargetKey(target?: VideoGenerationTarget): string {
  if (!target) return '';
  return target.source === 'workflow'
    ? `workflow:${encodeURIComponent(target.workflowId)}`
    : `openai:${encodeURIComponent(target.modelRef.providerId)}:${encodeURIComponent(target.modelRef.modelId)}`;
}

export function videoTargetFromKey(key: string): VideoGenerationTarget | undefined {
  if (!key) return undefined;
  const parts = key.split(':');
  try {
    if (parts.length === 2 && parts[0] === 'workflow' && parts[1]) {
      return { source: 'workflow', workflowId: decodeURIComponent(parts[1]) };
    }
    if (parts.length === 3 && parts[0] === 'openai' && parts[1] && parts[2]) {
      return {
        source: 'openai',
        modelRef: {
          providerId: decodeURIComponent(parts[1]),
          modelId: decodeURIComponent(parts[2]),
        },
      };
    }
  } catch {
    // 来自已保存选择或剪贴板的损坏键不能被当作另一个有效目标。
  }
  return undefined;
}

export function resolveVideoTarget(
  settings: VideoTargetSettings,
  target?: VideoGenerationTarget,
): ResolvedVideoTarget | undefined {
  if (!target) return undefined;
  if (target.source === 'workflow') {
    const workflow = settings.workflows.find((candidate) => candidate.id === target.workflowId);
    if (!workflow?.enabled || workflow.outputType !== 'video') return undefined;
    return {
      target,
      workflow,
      name: workflow.name,
      modes: workflow.modes,
      maxSeconds: workflow.maxSeconds,
      minSeconds: workflow.minSeconds ?? 0,
      durationOptions: workflow.durationOptions,
      maxReferences: workflow.maxReferences,
    };
  }
  const provider = settings.providers?.find(
    (candidate) => candidate.id === target.modelRef.providerId,
  );
  const model = provider?.models.find((candidate) => candidate.id === target.modelRef.modelId);
  if (!provider?.enabled || !model?.model.trim() || !supportsModelCapability(model, 'video')) {
    return undefined;
  }
  const durationOptions = videoModelDurationOptions(model);
  return {
    target,
    provider,
    model,
    name: model.name || model.model,
    modes: videoModelModes(model),
    maxSeconds: Math.max(...durationOptions),
    minSeconds: Math.min(...durationOptions),
    durationOptions,
    // Videos 协议只有一个 input_reference，不能把其他素材静默丢弃。
    maxReferences: videoModelModes(model).includes('I2VA') ? 1 : 0,
  };
}

export function isValidVideoSize(size: string): boolean {
  const dimensions = /^(\d+)x(\d+)$/.exec(size);
  return (
    !!dimensions &&
    dimensions.slice(1).every((value) => Number(value) >= 64 && Number(value) <= 8192)
  );
}

/** 使用模型声明的尺寸匹配画幅；不会修改视频本身的尺寸或裁切返回成品。 */
export function resolveApiVideoSize(
  model: ModelConfig,
  spec: Pick<VideoSpec, 'width' | 'height' | 'resolution'>,
): string {
  const sizes = videoModelSizes(model);
  assert(
    sizes.length && sizes.every(isValidVideoSize),
    'INVALID_VIDEO_SIZE',
    '视频模型的尺寸配置无效。',
  );
  const requestedRatio = spec.width / spec.height;
  // 旧视频保留原尺寸选择；明确选择档位后，只能从该档位的模型尺寸中匹配比例。
  const resolutionInfo = VIDEO_RESOLUTIONS.find((item) => item.value === spec.resolution);
  const compatibleSizes = resolutionInfo
    ? sizes.filter((size) => Math.min(...size.split('x').map(Number)) === resolutionInfo.height)
    : sizes;
  assert(
    compatibleSizes.length > 0,
    'UNSUPPORTED_RESOLUTION',
    `此视频模型不支持 ${videoResolutionLabel(spec.resolution ?? '')} 档位，请更换分辨率或视频模型。`,
  );
  return [...compatibleSizes].sort((left, right) => {
    const [leftWidth, leftHeight] = left.split('x').map(Number);
    const [rightWidth, rightHeight] = right.split('x').map(Number);
    return (
      Math.abs(Math.log(leftWidth / leftHeight / requestedRatio)) -
      Math.abs(Math.log(rightWidth / rightHeight / requestedRatio))
    );
  })[0];
}
