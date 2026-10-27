import type { Provider } from './domain';
import { supportsModelCapability } from './model-capabilities';

/** 界面摘要和服务端自动选模共用候选规则，避免停用配置仍被展示为自动使用。 */
export function availableModelChoices(providers: Provider[]) {
  return providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models
        .filter((model) => supportsModelCapability(model, 'text') && model.model.trim())
        .map((model) => ({ provider, model })),
    );
}
