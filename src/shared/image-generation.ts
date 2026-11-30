import {
  assert,
  type ImageGenerationTarget,
  type ModelConfig,
  type Project,
  type Provider,
  type Settings,
  type VideoSpec,
} from './domain';

import { supportsModelCapability } from './model-capabilities';

export const DEFAULT_IMAGE_CONCURRENCY = 1;
export const MAX_IMAGE_CONCURRENCY = 16;

export const DEFAULT_IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536', 'auto'];

// 各尺寸保持整数比例及 16 像素对齐，可同时用于图片工作流与支持灵活尺寸的模型。
export const WORKFLOW_IMAGE_SIZES = [
  '1024x1536',
  '1536x1024',
  '1008x1344',
  '1344x1008',
  '1024x1024',
  '864x1536',
  '1536x864',
  '1680x720',
  '1600x640',
];

export function supportsFlexibleImageSizes(model: string): boolean {
  return /^gpt-image-2(?:[.-][a-z0-9-]+)*$/i.test(model.trim());
}

export function defaultImageSizesForModel(model: string): string[] {
  return supportsFlexibleImageSizes(model)
    ? [...WORKFLOW_IMAGE_SIZES, 'auto']
    : DEFAULT_IMAGE_SIZES;
}

/** 21:9 与约分后的 7:3 等价，界面沿用通用的电影比例写法。 */
export function imageSizeRatio(size: string): string {
  if (size === 'auto') return '由模型决定';
  const dimensions = /^(\d+)x(\d+)$/.exec(size);
  if (!dimensions) return size;
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  if (!width || !height) return size;
  let divisor = width;
  let remainder = height;
  while (remainder) {
    const next = divisor % remainder;
    divisor = remainder;
    remainder = next;
  }
  const ratio = `${width / divisor}:${height / divisor}`;
  return ratio === '7:3' ? '21:9' : ratio;
}

/**
 * 写进图片提示词的尺寸说明：比例、朝向与像素尺寸，如“3:2 横幅 · 1536 × 1024”。
 * 朝向直接告诉模型怎么排版，界面上的“宽屏”“电影感”等叫法不进入提示词。
 */
export function imageSizePromptText(size: string): string {
  if (size === 'auto') return '由模型决定';
  const dimensions = /^(\d+)x(\d+)$/.exec(size);
  if (!dimensions) return size;
  const width = Number(dimensions[1]);
  const height = Number(dimensions[2]);
  const orientation = width > height ? '横幅' : width < height ? '竖幅' : '方图';
  return `${imageSizeRatio(size)} ${orientation} · ${width} × ${height}`;
}

/** 新配置独立设置图片超时；旧图片模型继续沿用已有超时，不影响已创建任务快照。 */
export function imageModelTimeoutMs(model: ModelConfig): number {
  return model.imageOptions?.timeoutMs ?? model.timeoutMs;
}

/** 单个图片接口的最大并发数；未设置或无效时回退为 1。 */
export function imageModelConcurrency(model?: Pick<ModelConfig, 'imageOptions'>): number {
  const value = model?.imageOptions?.maxConcurrency;
  if (value === undefined || !Number.isInteger(value)) return DEFAULT_IMAGE_CONCURRENCY;
  return Math.min(MAX_IMAGE_CONCURRENCY, Math.max(1, value));
}

/**
 * 同一提供商下不同图片模型可能对应不同下游接口和限流配额，
 * 并发桶按「提供商 + 模型」划分，互不阻塞。
 */
export function imageApiBucketKey(target: {
  providerId: string;
  modelId?: string;
  model?: string;
}): string {
  const modelKey = target.modelId || target.model || '';
  return `image-api:${target.providerId}:${modelKey}`;
}

/** 按当前设置解析该图片接口的并发上限；模型已被移除时回退为 1。 */
export function resolveImageApiConcurrency(
  providers: Provider[],
  target: { providerId: string; modelId?: string; model?: string },
): number {
  const provider = providers.find((item) => item.id === target.providerId);
  if (!provider) return DEFAULT_IMAGE_CONCURRENCY;
  const model =
    (target.modelId ? provider.models.find((item) => item.id === target.modelId) : undefined) ??
    (target.model ? provider.models.find((item) => item.model === target.model) : undefined);
  return imageModelConcurrency(model);
}

export function imageModelChoices(settings: Pick<Settings, 'providers'>) {
  return settings.providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => supportsModelCapability(model, 'image') && model.model.trim())
        .map((model) => ({ provider, model })),
    );
}

export function imageModelSizes(model: ModelConfig): string[] {
  return model.imageOptions?.sizes?.length
    ? model.imageOptions.sizes
    : defaultImageSizesForModel(model.model);
}

/** 显式配置优先；旧项目的图片工作流保持有效，只有主动选择继承才使用工作站默认。 */
export function selectImageGenerationTarget(
  project: Pick<Project, 'imageGeneration' | 'imageWorkflowId'>,
  settings: Pick<Settings, 'imageGenerationDefaults'>,
  override?: ImageGenerationTarget,
): ImageGenerationTarget | undefined {
  return (
    override ??
    project.imageGeneration ??
    (project.imageWorkflowId
      ? { source: 'workflow', workflowId: project.imageWorkflowId }
      : settings.imageGenerationDefaults)
  );
}

export function isValidImageSize(size: string) {
  if (size === 'auto') return true;
  const dimensions = /^(\d+)x(\d+)$/.exec(size);
  if (!dimensions) return false;
  return dimensions.slice(1).every((value) => Number(value) >= 64 && Number(value) <= 8192);
}

/** API 只接收模型支持的尺寸；自动匹配不改动视频规格，也不裁切返回图片。 */
export function resolveApiImageSize(
  model: ModelConfig,
  spec: Pick<VideoSpec, 'width' | 'height'>,
  requestedSize?: string,
): string {
  const sizes = imageModelSizes(model);
  if (requestedSize) {
    assert(
      sizes.includes(requestedSize),
      'INVALID_IMAGE_SIZE',
      '图片模型不支持所选尺寸，请在生图设置中重新选择。',
    );
    return requestedSize;
  }
  const dimensions = sizes.filter((size) => size !== 'auto');
  if (!dimensions.length) return 'auto';
  const requestedRatio = spec.width / spec.height;
  return dimensions.sort((left, right) => {
    const [leftWidth, leftHeight] = left.split('x').map(Number);
    const [rightWidth, rightHeight] = right.split('x').map(Number);
    return (
      Math.abs(Math.log(leftWidth / leftHeight / requestedRatio)) -
      Math.abs(Math.log(rightWidth / rightHeight / requestedRatio))
    );
  })[0];
}
