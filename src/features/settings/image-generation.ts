import type { StudioDb } from '../../storage/database';
import {
  assert,
  type ImageGenerationTarget,
  type Provider,
  type Workflow,
} from '../../shared/domain';
import {
  imageModelSizes,
  imageModelTimeoutMs,
  isValidImageSize,
  MAX_IMAGE_CONCURRENCY,
} from '../../shared/image-generation';
import { supportsModelCapability } from '../../shared/model-capabilities';
import { isValidVideoSize, videoModelTimeoutMs } from '../../shared/video-generation';

export function validateImageGenerationTarget(db: StudioDb, input?: ImageGenerationTarget) {
  if (input === undefined) return undefined;
  assert(input && typeof input === 'object', 'INVALID_IMAGE_TARGET', '请选择有效的图片生成方式。');
  if (input.source === 'workflow') {
    assert(
      typeof input.workflowId === 'string' && input.workflowId,
      'WORKFLOW_NOT_CONFIGURED',
      '请选择图片工作流。',
    );
    const workflow = db.require<Workflow>('workflow', input.workflowId);
    assert(workflow.enabled, 'WORKFLOW_NOT_CONFIGURED', '图片工作流已移除，请重新选择。');
    assert(
      workflow.outputType === 'image',
      'INVALID_WORKFLOW',
      '所选图片工作流不可用，请重新选择。',
    );
    return { source: 'workflow' as const, workflowId: workflow.id };
  }
  assert(input.source === 'openai', 'INVALID_IMAGE_TARGET', '请选择 ComfyUI 或 OpenAI 兼容 API。');
  assert(
    input.modelRef &&
      typeof input.modelRef.providerId === 'string' &&
      typeof input.modelRef.modelId === 'string',
    'IMAGE_MODEL_UNAVAILABLE',
    '请选择图片模型。',
  );
  const provider = db.require<Provider>('provider', input.modelRef.providerId);
  const model = provider.models.find((candidate) => candidate.id === input.modelRef.modelId);
  assert(
    provider.enabled && model && supportsModelCapability(model, 'image') && model.model.trim(),
    'IMAGE_MODEL_UNAVAILABLE',
    '图片模型不可用，请重新选择已启用的图片模型。',
  );
  assert(
    input.size === undefined ||
      (isValidImageSize(input.size) && imageModelSizes(model).includes(input.size)),
    'INVALID_IMAGE_SIZE',
    '图片模型不支持所选尺寸。',
  );
  return {
    source: 'openai' as const,
    modelRef: { providerId: provider.id, modelId: model.id },
    ...(input.size ? { size: input.size } : {}),
  };
}

export function validateImageModelOptions(provider: Pick<Provider, 'models'>) {
  for (const model of provider.models) {
    assert(
      model.capabilities === undefined ||
        (Array.isArray(model.capabilities) &&
          model.capabilities.length > 0 &&
          model.capabilities.every(
            (capability) =>
              capability === 'text' ||
              capability === 'image' ||
              capability === 'video' ||
              capability === 'speech',
          )),
      'INVALID_MODEL_CAPABILITIES',
      '请至少选择一种模型用途：文本、图像、视频或语音识别模型。',
    );
    assert(
      model.kind === undefined || model.kind === 'text' || model.kind === 'image',
      'INVALID_MODEL_KIND',
      '请选择有效的模型用途。',
    );
    if (supportsModelCapability(model, 'video')) {
      const options = model.videoOptions;
      assert(
        options === undefined ||
          (options && typeof options === 'object' && !Array.isArray(options)),
        'INVALID_VIDEO_OPTIONS',
        '视频模型参数无效。',
      );
      assert(
        options?.protocol === undefined || options.protocol === 'openai-videos',
        'INVALID_VIDEO_OPTIONS',
        '请选择支持的视频接口。',
      );
      assert(
        options?.modes === undefined ||
          (Array.isArray(options.modes) &&
            options.modes.length > 0 &&
            options.modes.every((mode) => mode === 'T2VA' || mode === 'I2VA')),
        'INVALID_VIDEO_OPTIONS',
        'Videos 接口当前支持文生视频与首帧图生视频。',
      );
      assert(
        options?.durationOptions === undefined ||
          (Array.isArray(options.durationOptions) &&
            options.durationOptions.length > 0 &&
            options.durationOptions.every(
              (seconds) => Number.isInteger(seconds) && seconds >= 1 && seconds <= 120,
            )),
        'INVALID_VIDEO_OPTIONS',
        '视频时长应为 1 至 120 秒的整数，使用逗号分隔。',
      );
      assert(
        options?.sizes === undefined ||
          (Array.isArray(options.sizes) &&
            options.sizes.length > 0 &&
            options.sizes.every((size) => typeof size === 'string' && isValidVideoSize(size))),
        'INVALID_VIDEO_SIZE',
        '视频尺寸应为宽x高（64 至 8192 像素）。',
      );
      const timeoutMs = videoModelTimeoutMs(model);
      assert(
        Number.isFinite(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 1200000,
        'INVALID_TIMEOUT',
        '视频接口请求超时应为 1 至 1200 秒。',
      );
      assert(model.model.trim(), 'INVALID_MODEL', '请填写视频模型名称。');
    }
    if (!supportsModelCapability(model, 'image')) continue;
    assert(model.model.trim(), 'INVALID_MODEL', '请填写图片模型名称。');
    const sizes = model.imageOptions?.sizes;
    assert(
      sizes === undefined ||
        (Array.isArray(sizes) &&
          sizes.length > 0 &&
          sizes.every((size) => typeof size === 'string' && isValidImageSize(size))),
      'INVALID_IMAGE_SIZE',
      '图片尺寸应为 auto 或宽x高（64 至 8192 像素）。',
    );
    const maximum = model.imageOptions?.maxReferences;
    assert(
      maximum === undefined || (Number.isInteger(maximum) && maximum >= 1 && maximum <= 16),
      'REFERENCE_LIMIT',
      'API 参考图上限应为 1 至 16 张。',
    );
    assert(
      model.imageOptions?.supportsReferences === undefined ||
        typeof model.imageOptions.supportsReferences === 'boolean',
      'INVALID_IMAGE_OPTIONS',
    );
    const timeoutMs = imageModelTimeoutMs(model);
    assert(
      Number.isFinite(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 1200000,
      'INVALID_TIMEOUT',
      '图片请求超时应为 1 至 1200 秒。',
    );
    const concurrency = model.imageOptions?.maxConcurrency;
    assert(
      concurrency === undefined ||
        (Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= MAX_IMAGE_CONCURRENCY),
      'INVALID_IMAGE_CONCURRENCY',
      `图片接口并发数应为 1 至 ${MAX_IMAGE_CONCURRENCY}。`,
    );
  }
}
