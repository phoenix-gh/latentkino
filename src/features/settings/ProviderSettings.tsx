import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { BrainCircuit, Check, Plus } from 'lucide-react';
import type { ModelConfig, Provider, Settings } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { Button, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import { ProviderEditor } from './ProviderEditor';
import { SettingsSectionHeading } from './SettingsSectionHeading';
import { availableModelChoices } from '../../shared/model-selection';
import { supportsModelCapability } from '../../shared/model-capabilities';

type ProviderSettingsProps = ViewProps & {
  settings: Settings;
  onNotice: (message: string) => void;
};

function describeDefaultModel(settings: Settings) {
  if (!settings.defaultModelRef) {
    const candidates = availableModelChoices(settings.providers);
    if (candidates.length !== 1) return uiText('尚未指定，请在下方选择默认模型。');
    const candidate = candidates[0];
    return uiText(
      '{0} · {1}（自动使用）',
      candidate.model.name || candidate.model.model,
      candidate.provider.name,
    );
  }
  const defaultProvider = settings.providers.find(
    (provider) => provider.id === settings.defaultModelRef?.providerId,
  );
  const defaultModel = defaultProvider?.models.find(
    (model) => model.id === settings.defaultModelRef?.modelId,
  );
  if (
    !defaultProvider?.enabled ||
    !defaultModel?.model.trim() ||
    !supportsModelCapability(defaultModel, 'text')
  ) {
    return uiText('已设默认模型不可用，请重新选择。');
  }
  return `${defaultModel.name || defaultModel.model} · ${defaultProvider.name}`;
}

/** 提供商与模型操作留在同一业务入口，页面外壳只管理设置分类。 */
export function ProviderSettings({ settings, onNotice, ...view }: ProviderSettingsProps) {
  const [editingProvider, setEditingProvider] = useState<Provider | null>();
  const defaultDescription = describeDefaultModel(settings);

  function setDefaultModel(provider: Provider, model: ModelConfig) {
    return view.run(async () => {
      await unwrap(
        window.studio.settings.setDefaultModel({ providerId: provider.id, modelId: model.id }),
      );
      await view.refresh();
      onNotice(uiText('已将 {0} 设为工作站默认模型。', model.name || model.model));
    });
  }

  function testModelConnection(provider: Provider, model: ModelConfig) {
    return view.run(async () => {
      await unwrap(
        window.studio.settings.testModel({ providerId: provider.id, modelId: model.id }),
      );
      onNotice(uiText('{0} / {1} 连接测试通过。', provider.name, model.name || model.model));
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('LLM 提供商')}
        description={uiText(
          '配置模型的文本、图像与视频能力；图片和视频的默认方案在对应生成设置中选择。',
        )}
      >
        <Button primary onClick={() => setEditingProvider(null)}>
          <Plus size={16} />
          {uiText('新增提供商')}
        </Button>
      </SettingsSectionHeading>
      <section className="settings-summary" aria-label={uiText('工作站默认模型')}>
        <BrainCircuit size={19} />
        <strong>{uiText('默认文本模型')}</strong>
        <span>{defaultDescription}</span>
      </section>
      {!settings.providers.length ? (
        <Empty
          title={uiText('添加第一个 LLM 提供商')}
          description={uiText('支持多个 OpenAI 兼容服务，每个提供商可以配置多个模型。')}
        />
      ) : (
        <div className="settings-list">
          {settings.providers.map((provider) => (
            <section
              className="settings-provider panel"
              key={provider.id}
              aria-label={uiText('LLM 提供商：{0}', provider.name)}
            >
              <div className="section-heading">
                <h3>
                  <BrainCircuit size={19} />
                  {provider.name}
                </h3>
                <Button small disabled={view.busy} onClick={() => setEditingProvider(provider)}>
                  {uiText('编辑')}
                </Button>
              </div>
              <dl className="settings-provider-details">
                <div>
                  <dt>{uiText('API 基址')}</dt>
                  <dd>{provider.baseUrl}</dd>
                </div>
                <div>
                  <dt>{uiText('接口类型')}</dt>
                  <dd>{provider.apiType === 'responses' ? 'Responses' : 'Chat Completions'}</dd>
                </div>
                <div>
                  <dt>{uiText('状态')}</dt>
                  <dd>
                    <Badge variant="secondary">
                      {provider.enabled ? uiText('已启用') : uiText('已停用')}
                    </Badge>
                  </dd>
                </div>
              </dl>
              <h4 className="settings-models-heading">{uiText('模型列表')}</h4>
              {provider.models.map((model) => {
                const supportsText = supportsModelCapability(model, 'text');
                const supportsImage = supportsModelCapability(model, 'image');
                const supportsVideo = supportsModelCapability(model, 'video');
                const supportsSpeech = supportsModelCapability(model, 'speech');
                const isDefault =
                  supportsText &&
                  settings.defaultModelRef?.providerId === provider.id &&
                  settings.defaultModelRef.modelId === model.id;
                return (
                  <div className="settings-model" key={model.id}>
                    <div className="settings-model-name">
                      <strong>
                        {model.name || model.model}{' '}
                        {supportsText && <Badge variant="secondary">{uiText('文本模型')}</Badge>}
                        {supportsImage && <Badge variant="secondary">{uiText('图像模型')}</Badge>}
                        {supportsVideo && <Badge variant="secondary">{uiText('视频模型')}</Badge>}
                        {supportsSpeech && <Badge variant="secondary">{uiText('语音识别')}</Badge>}
                      </strong>
                      <small>{model.model}</small>
                    </div>
                    <div className="settings-model-actions">
                      {supportsText &&
                        (isDefault ? (
                          <span className="success-text">
                            <Check size={14} />
                            {uiText('默认模型')}
                          </span>
                        ) : (
                          <Button
                            small
                            disabled={view.busy || !provider.enabled || !model.model.trim()}
                            onClick={() => setDefaultModel(provider, model)}
                          >
                            {uiText('设为默认')}
                          </Button>
                        ))}
                      {supportsText && (
                        <Button
                          small
                          disabled={view.busy || !provider.enabled || !model.model.trim()}
                          onClick={() => testModelConnection(provider, model)}
                        >
                          {uiText('测试连接')}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
              {!provider.models.length && (
                <p className="muted">{uiText('编辑提供商以添加模型。')}</p>
              )}
            </section>
          ))}
        </div>
      )}
      {editingProvider !== undefined && (
        <ProviderEditor
          provider={editingProvider ?? undefined}
          onClose={() => setEditingProvider(undefined)}
          {...view}
        />
      )}
    </>
  );
}
