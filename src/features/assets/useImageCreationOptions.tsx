import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ImageGenerationTarget, Project, Settings } from '../../shared/domain';
import {
  imageModelChoices,
  imageModelSizes,
  resolveApiImageSize,
  defaultImageSizesForModel,
  supportsFlexibleImageSizes,
  imageSizeRatio,
} from '../../shared/image-generation';
import { Field, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import {
  LEGACY_API_IMAGE_SIZES,
  WORKFLOW_IMAGE_SIZES,
  resolveInitialImageConnection,
  type ImageCreationDraft,
} from './image-creation-selection';

const RATIO_LABELS: Record<string, string> = {
  '2:3': '海报',
  '3:2': '照片打印',
  '4:3': '演示文稿',
  '1:1': '正方形',
  '9:16': '故事',
  '16:9': '宽屏',
  '21:9': '电影感',
  '5:2': '横幅',
};

function imageSizeLabel(size: string) {
  if (size === 'auto') return uiText('由模型决定');
  const ratio = imageSizeRatio(size);
  const label = RATIO_LABELS[ratio];
  return `${ratio}${label ? ` ${label}` : ''} · ${size.replace('x', ' × ')}`;
}

function apiChoiceValue(providerId: string, modelId: string) {
  return `api:${JSON.stringify([providerId, modelId])}`;
}

/** 两种创作入口共用连接选择；配置失效仅提示重选，不自动换成另一付费模型。 */
export function useImageCreationOptions(
  project: Project,
  initialDraft: ImageCreationDraft,
  allowManual = true,
) {
  const [settings, setSettings] = useState<Settings>();
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState(() => ({
    source: initialDraft.source ?? ('workflow' as const),
    workflowId: initialDraft.workflowId ?? project.imageWorkflowId ?? '',
    providerId: initialDraft.providerId ?? '',
    modelId: initialDraft.modelId ?? '',
    model: initialDraft.model ?? '',
    manualApi: allowManual && !!initialDraft.manualApi,
    size: initialDraft.size ?? '1024x1024',
  }));
  const originalDraft = useRef(initialDraft);

  useEffect(() => {
    let alive = true;
    let initialized = false;
    let requestSequence = 0;
    async function loadSettings() {
      const sequence = ++requestSequence;
      try {
        const loaded = await unwrap(window.studio.settings.list());
        if (!alive || sequence !== requestSequence) return;
        setSettings(loaded);
        if (!initialized) {
          setConnection(
            resolveInitialImageConnection(project, loaded, originalDraft.current, allowManual),
          );
          initialized = true;
        }
        setReady(true);
      } catch (error) {
        if (alive) toast.error(error instanceof Error ? error.message : String(error));
      }
    }
    void loadSettings();
    const unsubscribe = window.studio.subscribe((event) => {
      if (['settings.updated', 'workflow.inspected', 'cloud.updated'].includes(event.type)) {
        void loadSettings();
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [project.id, allowManual]);

  const choices = settings ? imageModelChoices(settings) : [];
  const workflows =
    settings?.workflows.filter((workflow) => workflow.enabled && workflow.outputType === 'image') ??
    [];
  const selectedModel = choices.find(
    (choice) =>
      choice.provider.id === connection.providerId && choice.model.id === connection.modelId,
  );
  const selectedWorkflow = workflows.find((workflow) => workflow.id === connection.workflowId);
  const availableSizes =
    connection.source === 'workflow'
      ? WORKFLOW_IMAGE_SIZES
      : connection.manualApi || !selectedModel
        ? supportsFlexibleImageSizes(connection.model)
          ? defaultImageSizesForModel(connection.model)
          : LEGACY_API_IMAGE_SIZES
        : imageModelSizes(selectedModel.model);
  const selectedValue =
    connection.source === 'workflow'
      ? selectedWorkflow
        ? `workflow:${connection.workflowId}`
        : ''
      : connection.manualApi && allowManual
        ? 'manual'
        : selectedModel
          ? apiChoiceValue(connection.providerId, connection.modelId)
          : '';
  const manualProvider = settings?.providers.find(
    (provider) => provider.enabled && provider.id === connection.providerId,
  );
  const valid =
    ready &&
    availableSizes.includes(connection.size) &&
    (connection.source === 'workflow'
      ? !!selectedWorkflow
      : connection.manualApi
        ? allowManual && !!manualProvider && !!connection.model.trim()
        : !!selectedModel);
  const target: ImageGenerationTarget | undefined =
    connection.source === 'workflow'
      ? { source: 'workflow', workflowId: connection.workflowId }
      : connection.manualApi
        ? undefined
        : {
            source: 'openai',
            modelRef: { providerId: connection.providerId, modelId: connection.modelId },
            size: connection.size,
          };

  function selectConnection(value: string) {
    if (value === 'manual' && allowManual) {
      setConnection((previous) => {
        const model = previous.model || 'gpt-image-1.5';
        const sizes = supportsFlexibleImageSizes(model)
          ? defaultImageSizesForModel(model)
          : LEGACY_API_IMAGE_SIZES;
        return {
          ...previous,
          source: 'openai',
          manualApi: true,
          providerId:
            previous.providerId ||
            settings?.providers.find((provider) => provider.enabled)?.id ||
            '',
          model,
          size: sizes.includes(previous.size) ? previous.size : '1024x1024',
        };
      });
      return;
    }
    const workflow = workflows.find((candidate) => `workflow:${candidate.id}` === value);
    if (workflow) {
      setConnection((previous) => ({
        ...previous,
        source: 'workflow',
        workflowId: workflow.id,
        manualApi: false,
        size: WORKFLOW_IMAGE_SIZES.includes(previous.size) ? previous.size : '1024x1024',
      }));
      return;
    }
    const choice = choices.find(
      (candidate) => apiChoiceValue(candidate.provider.id, candidate.model.id) === value,
    );
    if (!choice) return;
    setConnection((previous) => ({
      ...previous,
      source: 'openai',
      providerId: choice.provider.id,
      modelId: choice.model.id,
      model: choice.model.model,
      manualApi: false,
      size: imageModelSizes(choice.model).includes(previous.size)
        ? previous.size
        : resolveApiImageSize(choice.model, project.defaultSpec),
    }));
  }

  const modelControl = (
    <>
      <NativeSelect
        aria-label={uiText('图片模型')}
        selectedLabel={
          selectedValue
            ? connection.manualApi
              ? uiText('手动填写服务与模型')
              : selectedModel?.model.name || selectedModel?.model.model || selectedWorkflow?.name
            : undefined
        }
        value={selectedValue}
        disabled={!ready}
        onChange={(event) => selectConnection(event.target.value)}
      >
        {!selectedValue && (
          <option value="">
            {ready ? uiText('当前选择不可用，请重新选择') : uiText('正在读取图片模型…')}
          </option>
        )}
        {choices.length > 0 && (
          <optgroup label={uiText('线上 API')}>
            {choices.map((choice) => (
              <option
                key={apiChoiceValue(choice.provider.id, choice.model.id)}
                value={apiChoiceValue(choice.provider.id, choice.model.id)}
              >
                {choice.provider.name} · {choice.model.name || choice.model.model}
              </option>
            ))}
          </optgroup>
        )}
        {workflows.length > 0 && (
          <optgroup label="ComfyUI">
            {workflows.map((workflow) => (
              <option key={workflow.id} value={`workflow:${workflow.id}`}>
                ComfyUI · {workflow.name}
              </option>
            ))}
          </optgroup>
        )}
        {allowManual && <option value="manual">{uiText('手动填写服务与模型')}</option>}
      </NativeSelect>
    </>
  );
  const sizeControl = (
    <>
      <NativeSelect
        aria-label={uiText('图片尺寸')}
        selectedLabel={
          availableSizes.includes(connection.size) ? imageSizeRatio(connection.size) : undefined
        }
        value={connection.size}
        disabled={!ready}
        onChange={(event) =>
          setConnection((previous) => ({ ...previous, size: event.target.value }))
        }
      >
        {!availableSizes.includes(connection.size) && (
          <option value={connection.size}>{uiText('原尺寸不可用，请重新选择')}</option>
        )}
        {availableSizes.map((size) => (
          <option key={size} value={size}>
            {uiText(imageSizeLabel(size))}
          </option>
        ))}
      </NativeSelect>
    </>
  );
  const manualControls =
    connection.source === 'openai' && connection.manualApi && allowManual ? (
      <div className="image-manual-controls">
        <Field label={uiText('API 服务')}>
          <NativeSelect
            value={manualProvider ? connection.providerId : ''}
            onChange={(event) =>
              setConnection((previous) => ({ ...previous, providerId: event.target.value }))
            }
          >
            {!manualProvider && <option value="">{uiText('选择服务')}</option>}
            {settings?.providers
              .filter((provider) => provider.enabled)
              .map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name}
                </option>
              ))}
          </NativeSelect>
        </Field>
        <Field label={uiText('自定义图片模型')}>
          <Input
            value={connection.model}
            placeholder={uiText('例如 gpt-image-1.5')}
            onChange={(event) =>
              setConnection((previous) => ({ ...previous, model: event.target.value }))
            }
          />
        </Field>
      </div>
    ) : undefined;

  return {
    settings,
    ready,
    ...connection,
    target,
    valid,
    modelControl,
    sizeControl,
    manualControls,
    connectionDraft: connection,
  };
}
