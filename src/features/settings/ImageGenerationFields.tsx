import type { ImageGenerationTarget, Settings } from '../../shared/domain';
import { imageModelChoices, imageModelSizes } from '../../shared/image-generation';
import { NativeSelect } from '../../components/ui/native-select';
import { Field } from '../../renderer/ui';

type ImageGenerationFieldsProps = {
  value?: ImageGenerationTarget;
  settings: Settings;
  onChange: (value: ImageGenerationTarget | undefined) => void;
  emptyLabel?: string;
};

/** 工作站和项目共用同一份生图目标表单，空值由调用方解释为未配置或继承。 */
export function ImageGenerationFields({
  value,
  settings,
  onChange,
  emptyLabel = '未指定图片生成方式',
}: ImageGenerationFieldsProps) {
  const workflows = settings.workflows.filter(
    (workflow) => workflow.enabled && workflow.outputType === 'image',
  );
  const models = imageModelChoices(settings);
  const selectedModel =
    value?.source === 'openai'
      ? models.find(
          ({ provider, model }) =>
            provider.id === value.modelRef.providerId && model.id === value.modelRef.modelId,
        )?.model
      : undefined;
  const selectedModelValue =
    value?.source === 'openai'
      ? JSON.stringify([value.modelRef.providerId, value.modelRef.modelId])
      : '';
  const sizes = selectedModel ? imageModelSizes(selectedModel) : [];

  function changeSource(source: string) {
    if (source === 'workflow') {
      onChange({ source: 'workflow', workflowId: workflows[0]?.id ?? '' });
    } else if (source === 'openai') {
      const candidate = models[0];
      onChange({
        source: 'openai',
        modelRef: {
          providerId: candidate?.provider.id ?? '',
          modelId: candidate?.model.id ?? '',
        },
      });
    } else {
      onChange(undefined);
    }
  }

  function changeModel(serializedModelRef: string) {
    if (!serializedModelRef) return;
    const [providerId, modelId] = JSON.parse(serializedModelRef) as [string, string];
    // 更换模型后重新按画幅匹配尺寸，避免携带旧模型不支持的固定尺寸。
    onChange({ source: 'openai', modelRef: { providerId, modelId } });
  }

  return (
    <div className="image-generation-fields">
      <Field label="图片生成方式">
        <NativeSelect
          value={value?.source ?? ''}
          onChange={(event) => changeSource(event.target.value)}
        >
          <option value="">{emptyLabel}</option>
          <option value="workflow">ComfyUI 工作流</option>
          <option value="openai">OpenAI 兼容 API</option>
        </NativeSelect>
      </Field>
      {value?.source === 'workflow' && (
        <Field label="图片工作流">
          <NativeSelect
            value={value.workflowId}
            onChange={(event) => onChange({ source: 'workflow', workflowId: event.target.value })}
          >
            <option value="">请选择图片工作流</option>
            {value.workflowId &&
              !workflows.some((workflow) => workflow.id === value.workflowId) && (
                <option value={value.workflowId}>原图片工作流已不可用，请重新选择</option>
              )}
            {workflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      {value?.source === 'openai' && (
        <>
          <Field label="图片模型" hint="在 LLM 提供商中勾选模型的图像能力后，可在这里选择。">
            <NativeSelect
              value={selectedModelValue}
              onChange={(event) => changeModel(event.target.value)}
            >
              {!selectedModel && (
                <option value={selectedModelValue}>
                  {value.modelRef.modelId
                    ? '原图片模型已不可用，请重新选择'
                    : '请先配置图片生成模型'}
                </option>
              )}
              {models.map(({ provider, model }) => (
                <option
                  key={JSON.stringify([provider.id, model.id])}
                  value={JSON.stringify([provider.id, model.id])}
                >
                  {provider.name} / {model.name || model.model}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field
            label="图片尺寸"
            hint="只影响生成图片，不修改视频规格。自动匹配会按画幅选择模型支持的尺寸。"
          >
            <NativeSelect
              value={value.size ?? ''}
              disabled={!selectedModel}
              onChange={(event) => onChange({ ...value, size: event.target.value || undefined })}
            >
              <option value="">按画幅匹配支持尺寸</option>
              {value.size && !sizes.includes(value.size) && (
                <option value={value.size}>原尺寸 {value.size} 已不可用，请重新选择</option>
              )}
              {sizes.map((size) => (
                <option key={size} value={size}>
                  {size === 'auto' ? 'auto（由图片服务决定）' : size}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {selectedModel && (
            <p
              className="muted image-generation-capability"
              title="参考图能力由提供商配置决定；服务不支持时请切换到兼容的图片模型或 ComfyUI 工作流。"
            >
              {selectedModel.imageOptions?.supportsReferences
                ? `支持参考图${selectedModel.imageOptions.maxReferences ? `，最多 ${selectedModel.imageOptions.maxReferences} 张` : ''}。`
                : '此模型未配置参考图支持。'}
            </p>
          )}
        </>
      )}
    </div>
  );
}
