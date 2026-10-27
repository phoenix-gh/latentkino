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
} from '../../shared/image-generation';
import { supportsModelCapability } from '../../shared/model-capabilities';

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
            (capability) => capability === 'text' || capability === 'image',
          )),
      'INVALID_MODEL_CAPABILITIES',
      '请至少选择一种模型用途：文本模型或图像模型。',
    );
    assert(
      model.kind === undefined || model.kind === 'text' || model.kind === 'image',
      'INVALID_MODEL_KIND',
      '请选择有效的模型用途。',
    );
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
  }
}
