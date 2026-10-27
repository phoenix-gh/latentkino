import type { ModelCapability, ModelConfig } from './domain';

/** 显式能力列表优先；旧的单用途配置及未标用途的文本模型无需迁移。 */
export function modelCapabilities(
  model: Pick<ModelConfig, 'kind' | 'capabilities'>,
): ModelCapability[] {
  return model.capabilities ?? [model.kind ?? 'text'];
}

export function supportsModelCapability(
  model: Pick<ModelConfig, 'kind' | 'capabilities'>,
  capability: ModelCapability,
): boolean {
  return modelCapabilities(model).includes(capability);
}
