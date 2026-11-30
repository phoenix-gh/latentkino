import { uiText } from '../../renderer/i18n/text';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import React, { useState, useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type {
  Provider,
  HeaderConfig,
  ComfyService,
  ModelConfig,
  ModelCapability,
} from '../../shared/domain';
import { Button, Field, Modal, unwrap, type ViewProps } from '../../renderer/ui';
import {
  imageModelConcurrency,
  imageModelSizes,
  imageModelTimeoutMs,
  MAX_IMAGE_CONCURRENCY,
} from '../../shared/image-generation';
import { modelCapabilities, supportsModelCapability } from '../../shared/model-capabilities';
import { NoticeToast } from '../../renderer/NoticeToast';
import { VideoModelOptionsEditor } from './VideoModelOptionsEditor';
export function HeaderEditor({
  headers,
  onChange,
}: {
  headers: HeaderConfig[];
  onChange: (rows: HeaderConfig[]) => void;
}) {
  const patch = (i: number, p: Partial<HeaderConfig>) =>
    onChange(headers.map((h, j) => (i === j ? { ...h, ...p } : h)));
  return (
    <div className="headers-editor">
      <div className="section-heading">
        <h3>{uiText('自定义 Headers')}</h3>
        <Button
          small
          onClick={() =>
            onChange([...headers, { name: '', value: '', enabled: true, sensitive: false }])
          }
        >
          <Plus size={14} />
          {uiText('新增')}
        </Button>
      </div>
      {headers.map((h, i) => (
        <div className="header-row" key={i}>
          <Input
            aria-label={uiText('请求头 {0} 名称', i + 1)}
            placeholder={uiText('Header 名称')}
            value={h.name}
            onChange={(e) => patch(i, { name: e.target.value })}
          />
          <Input
            aria-label={uiText('请求头 {0} 值', i + 1)}
            type={h.sensitive ? 'password' : 'text'}
            placeholder={uiText('值')}
            value={h.value}
            onChange={(e) => patch(i, { value: e.target.value })}
          />
          <label>
            <input
              type="checkbox"
              checked={h.enabled}
              onChange={(e) => patch(i, { enabled: e.target.checked })}
            />
            {uiText('启用')}
          </label>
          <label>
            <input
              type="checkbox"
              checked={h.sensitive ?? false}
              onChange={(e) => patch(i, { sensitive: e.target.checked })}
            />
            {uiText('隐藏')}
          </label>
          <button
            className="icon-button"
            aria-label={uiText('删除请求头 {0}', i + 1)}
            onClick={() => onChange(headers.filter((_, j) => i !== j))}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <small className="muted">
        {uiText('同名时覆盖默认请求头，不区分大小写。密钥类值请勾选隐藏。')}
      </small>
    </div>
  );
}
export function ProviderEditor({
  provider,
  onClose,
  ...view
}: ViewProps & { provider?: Provider; onClose: () => void }) {
  const [draft, setDraft] = useState<Partial<Provider> & { clearKey?: boolean }>(
    provider
      ? { ...provider, apiKey: '' }
      : { name: '', baseUrl: '', apiKey: '', headers: [], models: [], enabled: true },
  );
  const [available, setAvailable] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [discoveryNotice, setDiscoveryNotice] = useState('');
  const [query, setQuery] = useState('');
  const signature = JSON.stringify({
    id: draft.id,
    baseUrl: draft.baseUrl,
    apiKey: draft.apiKey,
    headers: draft.headers,
    clearKey: draft.clearKey,
  });
  const latestSignature = useRef(signature);
  latestSignature.current = signature;
  const discover = () =>
    view.run(async () => {
      setAvailable([]);
      setChosen([]);
      setDiscoveryNotice('');
      const before = signature;
      const models = await unwrap(
        window.studio.settings.fetchModels({
          id: draft.id,
          baseUrl: draft.baseUrl ?? '',
          apiKey: draft.apiKey,
          headers: draft.headers ?? [],
          clearKey: draft.clearKey,
        }),
      );
      if (before !== latestSignature.current) {
        setDiscoveryNotice(uiText('连接设置已改变，请重新获取模型列表。'));
        return;
      }
      setAvailable(models);
      setDiscoveryNotice(
        models.length
          ? uiText('已获取 {0} 个模型，选择后添加，保存提供商后生效。', models.length)
          : uiText('服务返回的模型列表为空，可继续手动添加。'),
      );
    });
  const patch = (p: Partial<typeof draft>) => setDraft({ ...draft, ...p });
  const modelPatch = (i: number, p: Partial<ModelConfig>) =>
    patch({ models: draft.models!.map((m, j) => (i === j ? { ...m, ...p } : m)) });
  return (
    <Modal
      title={provider ? uiText('编辑 LLM 提供商') : uiText('新增 LLM 提供商')}
      wide
      onClose={onClose}
    >
      <NoticeToast message={discoveryNotice} />
      <div className="form-grid">
        <Field label={uiText('提供商名称')}>
          <Input value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
        </Field>
        <Field
          label={uiText('API 基址')}
          hint={uiText('包含服务要求的版本路径，例如 https://服务地址/v1')}
        >
          <Input
            value={draft.baseUrl}
            onChange={(e) => patch({ baseUrl: e.target.value })}
            placeholder="https://…/v1"
          />
        </Field>
      </div>
      <Field
        label={uiText('接口类型')}
        hint={uiText(
          '用于文字模型；图片和视频分别使用对应的兼容接口，服务地址无需填写接口末尾路径。',
        )}
      >
        <NativeSelect
          value={draft.apiType ?? 'chat-completions'}
          onChange={(e) => patch({ apiType: e.target.value as Provider['apiType'] })}
        >
          <option value="chat-completions">Chat Completions（/chat/completions）</option>
          <option value="responses">Responses（/responses）</option>
        </NativeSelect>
      </Field>
      <Field
        label="API Key"
        hint={
          provider?.apiKey ? uiText('已有密钥，留空保留原值。') : uiText('密钥由本机加密保存。')
        }
      >
        <Input
          type="password"
          autoComplete="off"
          value={draft.apiKey}
          onChange={(e) => patch({ apiKey: e.target.value })}
        />
      </Field>
      <div className="row">
        <label className="check-row">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => patch({ enabled: e.target.checked })}
          />
          {uiText('启用提供商')}
        </label>
        {provider && (
          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.clearKey ?? false}
              onChange={(e) => patch({ clearKey: e.target.checked })}
            />
            {uiText('清除已保存密钥')}
          </label>
        )}
      </div>
      <HeaderEditor headers={draft.headers ?? []} onChange={(headers) => patch({ headers })} />
      <div className="section-heading">
        <h3>{uiText('模型列表')}</h3>
        <div className="row">
          <Button small disabled={view.busy || !draft.baseUrl?.trim()} onClick={discover}>
            {uiText('获取模型列表')}
          </Button>
          <Button
            small
            onClick={() =>
              patch({
                models: [
                  ...(draft.models ?? []),
                  { id: crypto.randomUUID(), name: '', model: '', timeoutMs: 120000 },
                ],
              })
            }
          >
            <Plus size={15} />
            {uiText('添加模型')}
          </Button>
        </div>
      </div>
      <p className="muted">
        {uiText('模型用途可多选，请按服务商支持的能力勾选；至少保留一种用途。')}
      </p>
      {available.length > 0 && (
        <section className="panel">
          <Field label={uiText('筛选可用模型')}>
            <Input value={query} onChange={(e) => setQuery(e.target.value)} />
          </Field>
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            {available
              .filter((id) => id.toLowerCase().includes(query.toLowerCase()))
              .map((id) => {
                const exists = draft.models?.some((m) => m.model === id);
                return (
                  <label className="check-row" key={id}>
                    <input
                      type="checkbox"
                      disabled={exists || view.busy}
                      checked={!!exists || chosen.includes(id)}
                      onChange={(e) =>
                        setChosen((list) =>
                          e.target.checked ? [...list, id] : list.filter((x) => x !== id),
                        )
                      }
                    />
                    {id}
                    {exists ? uiText('（已添加）') : ''}
                  </label>
                );
              })}
          </div>
          <Button
            small
            disabled={view.busy || !chosen.length}
            onClick={() => {
              setDraft((current) => ({
                ...current,
                models: [
                  ...(current.models ?? []),
                  ...chosen
                    .filter((id) => !current.models?.some((m) => m.model === id))
                    .map((model) => ({
                      id: crypto.randomUUID(),
                      name: model,
                      model,
                      timeoutMs: 120000,
                    })),
                ],
              }));
              setChosen([]);
            }}
          >
            {uiText('添加所选模型')}
          </Button>
        </section>
      )}
      {draft.models?.map((model, index) => (
        <ProviderModelEditor
          key={model.id}
          model={model}
          apiType={draft.apiType}
          onChange={(changes) => modelPatch(index, changes)}
          onRemove={() =>
            patch({
              models: draft.models!.filter((configuredModel) => configuredModel.id !== model.id),
            })
          }
        />
      ))}
      <div className="modal-actions">
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button
          primary
          disabled={view.busy}
          onClick={() =>
            void view.run(async () => {
              await unwrap(window.studio.settings.saveProvider(draft as Provider));
              await view.refresh();
              onClose();
            })
          }
        >
          {uiText('保存提供商')}
        </Button>
      </div>
    </Modal>
  );
}

function ProviderModelEditor({
  model,
  apiType,
  onChange,
  onRemove,
}: {
  model: ModelConfig;
  apiType: Provider['apiType'];
  onChange: (changes: Partial<ModelConfig>) => void;
  onRemove: () => void;
}) {
  const capabilities = modelCapabilities(model);
  const supportsText = supportsModelCapability(model, 'text');
  const supportsImage = supportsModelCapability(model, 'image');
  const supportsVideo = supportsModelCapability(model, 'video');
  const supportsSpeech = supportsModelCapability(model, 'speech');

  function changeCapability(capability: ModelCapability, enabled: boolean) {
    const nextCapabilities = enabled
      ? [...capabilities, capability]
      : capabilities.filter((selected) => selected !== capability);
    if (!nextCapabilities.length) return;
    const changes: Partial<ModelConfig> = { capabilities: nextCapabilities, kind: undefined };
    // 各用途独立保留参数；旧图像模型的共享超时在增加文本能力时先迁到图片配置。
    if (enabled && capability === 'image') {
      changes.imageOptions = {
        ...model.imageOptions,
        timeoutMs: model.imageOptions?.timeoutMs ?? Math.max(model.timeoutMs, 600000),
      };
    }
    if (enabled && capability === 'text' && supportsImage) {
      changes.imageOptions = { ...model.imageOptions, timeoutMs: imageModelTimeoutMs(model) };
      changes.timeoutMs = Math.min(model.timeoutMs, 300000);
    }
    if (enabled && capability === 'video') {
      changes.videoOptions = { ...model.videoOptions, protocol: 'openai-videos' };
    }
    onChange(changes);
  }

  return (
    <section
      className="model-row"
      aria-label={uiText('模型：{0}', model.name || model.model || uiText('新模型'))}
    >
      <div className="form-grid">
        <Field label={uiText('显示名称')}>
          <Input value={model.name} onChange={(event) => onChange({ name: event.target.value })} />
        </Field>
        <Field label={uiText('实际模型名称')}>
          <Input
            value={model.model}
            onChange={(event) => onChange({ model: event.target.value })}
          />
        </Field>
        <fieldset className="field model-capabilities">
          <legend>{uiText('模型用途（可多选）')}</legend>
          <div className="model-capability-options">
            <label className="check-row">
              <input
                type="checkbox"
                checked={supportsText}
                disabled={supportsText && capabilities.length === 1}
                onChange={(event) => changeCapability('text', event.target.checked)}
              />
              <span>{uiText('文本模型')}</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={supportsImage}
                disabled={supportsImage && capabilities.length === 1}
                onChange={(event) => changeCapability('image', event.target.checked)}
              />
              <span>{uiText('图像模型')}</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={supportsVideo}
                disabled={supportsVideo && capabilities.length === 1}
                onChange={(event) => changeCapability('video', event.target.checked)}
              />
              <span>{uiText('视频模型')}</span>
            </label>
            <label
              className="check-row"
              title={uiText('OpenAI 兼容的 /audio/transcriptions 接口，用于成片剪辑自动生成字幕')}
            >
              <input
                type="checkbox"
                checked={supportsSpeech}
                disabled={supportsSpeech && capabilities.length === 1}
                onChange={(event) => changeCapability('speech', event.target.checked)}
              />
              <span>{uiText('语音识别模型')}</span>
            </label>
          </div>
        </fieldset>
      </div>
      {supportsImage && <ImageModelOptionsEditor model={model} onChange={onChange} />}
      {supportsVideo && <VideoModelOptionsEditor model={model} onChange={onChange} />}
      {supportsSpeech && !supportsText && (
        <details>
          <summary>{uiText('调用参数')}</summary>
          <div className="form-grid three">
            <Field label={uiText('识别超时（秒）')}>
              <Input
                type="number"
                min={1}
                max={600}
                value={model.timeoutMs / 1000}
                onChange={(event) => onChange({ timeoutMs: Number(event.target.value) * 1000 })}
              />
            </Field>
          </div>
        </details>
      )}
      {supportsText && (
        <details>
          <summary>{uiText('调用参数')}</summary>
          <div className="form-grid three">
            <Field label={uiText('温度（可选）')}>
              <Input
                type="number"
                step="0.1"
                min={0}
                max={2}
                value={model.temperature ?? ''}
                onChange={(event) =>
                  onChange({
                    temperature: event.target.value ? Number(event.target.value) : undefined,
                  })
                }
              />
            </Field>
            <Field label={uiText('最大输出 token（可选）')}>
              <Input
                type="number"
                min={1}
                value={model.maxTokens ?? ''}
                onChange={(event) =>
                  onChange({
                    maxTokens: event.target.value ? Number(event.target.value) : undefined,
                  })
                }
              />
            </Field>
            <Field label={uiText('超时（秒）')}>
              <Input
                type="number"
                min={1}
                max={300}
                value={model.timeoutMs / 1000}
                onChange={(event) => onChange({ timeoutMs: Number(event.target.value) * 1000 })}
              />
            </Field>
            <Field label={uiText('输出长度字段')}>
              {apiType === 'responses' ? (
                <Input readOnly value="max_output_tokens" />
              ) : (
                <NativeSelect
                  value={model.tokenLimitField ?? 'max_tokens'}
                  onChange={(event) =>
                    onChange({
                      tokenLimitField: event.target.value as ModelConfig['tokenLimitField'],
                    })
                  }
                >
                  <option value="max_tokens">max_tokens</option>
                  <option value="max_completion_tokens">max_completion_tokens</option>
                </NativeSelect>
              )}
            </Field>
          </div>
        </details>
      )}
      <button className="text-button danger" onClick={onRemove}>
        {uiText('移除此模型')}
      </button>
    </section>
  );
}

function ImageModelOptionsEditor({
  model,
  onChange,
}: {
  model: ModelConfig;
  onChange: (changes: Partial<ModelConfig>) => void;
}) {
  // 尺寸输入保留用户尚未输入完的分隔符，避免每次转换数组后吞掉逗号或空格。
  const [sizesText, setSizesText] = useState(model.imageOptions?.sizes?.join(', ') ?? '');
  const options = model.imageOptions ?? {};

  function changeSizes(text: string) {
    setSizesText(text);
    const sizes = [...new Set(text.split(/[\s,，]+/).filter(Boolean))];
    onChange({ imageOptions: { ...options, sizes: sizes.length ? sizes : undefined } });
  }

  function changeReferenceSupport(supportsReferences: boolean) {
    onChange({
      imageOptions: {
        ...options,
        supportsReferences,
        maxReferences: supportsReferences ? (options.maxReferences ?? 1) : undefined,
      },
    });
  }

  return (
    <div className="image-model-options">
      <Field
        label={uiText('支持的图片尺寸')}
        hint={uiText(
          '使用逗号或空格分隔，例如 1024x1024。留空使用 {0}。',
          imageModelSizes({ ...model, imageOptions: undefined }).join('、'),
        )}
      >
        <Input
          value={sizesText}
          onChange={(event) => changeSizes(event.target.value)}
          placeholder="1024x1024, 1536x1024, 1024x1536, auto"
        />
      </Field>
      <div className="form-grid">
        <Field
          label={uiText('图片请求超时（秒）')}
          hint={uiText('按服务生成耗时设置，最多等待 1200 秒。')}
        >
          <Input
            type="number"
            min={1}
            max={1200}
            value={imageModelTimeoutMs(model) / 1000}
            onChange={(event) =>
              onChange({
                imageOptions: { ...options, timeoutMs: Number(event.target.value) * 1000 },
              })
            }
          />
        </Field>
        <Field
          label={uiText('最大并发数')}
          hint={uiText('该图片接口同时执行的任务上限（1 至 {0}），默认 1。', MAX_IMAGE_CONCURRENCY)}
        >
          <Input
            type="number"
            min={1}
            max={MAX_IMAGE_CONCURRENCY}
            value={imageModelConcurrency(model)}
            onChange={(event) =>
              onChange({
                imageOptions: { ...options, maxConcurrency: Number(event.target.value) },
              })
            }
          />
        </Field>
        {options.supportsReferences && (
          <Field label={uiText('最多参考图')}>
            <Input
              type="number"
              min={1}
              max={16}
              value={options.maxReferences ?? 1}
              onChange={(event) =>
                onChange({
                  imageOptions: { ...options, maxReferences: Number(event.target.value) },
                })
              }
            />
          </Field>
        )}
      </div>
      <label
        className="check-row"
        title={uiText('仅在服务支持 OpenAI 兼容图片编辑接口时启用；不支持时不会忽略已有参考图。')}
      >
        <input
          type="checkbox"
          checked={options.supportsReferences ?? false}
          onChange={(event) => changeReferenceSupport(event.target.checked)}
        />
        {uiText('支持参考图')}
      </label>
    </div>
  );
}

export function ComfyServiceEditor({
  service,
  onClose,
  ...view
}: ViewProps & { service?: ComfyService; onClose: () => void }) {
  const [draft, setDraft] = useState<Partial<ComfyService>>(
    service ?? { name: '', baseUrl: 'http://127.0.0.1:8188', headers: [], enabled: true },
  );
  return (
    <Modal
      title={service ? uiText('编辑 ComfyUI 服务') : uiText('新增 ComfyUI 服务')}
      wide
      onClose={onClose}
    >
      <Field label={uiText('服务名称')}>
        <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </Field>
      <Field label={uiText('服务地址')}>
        <Input
          value={draft.baseUrl}
          onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
        />
      </Field>
      <HeaderEditor
        headers={draft.headers ?? []}
        onChange={(headers) => setDraft({ ...draft, headers })}
      />
      <label className="check-row">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
        />
        {uiText('启用服务')}
      </label>
      <div className="modal-actions">
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button
          primary
          disabled={view.busy}
          onClick={() =>
            void view.run(async () => {
              await unwrap(window.studio.settings.saveComfyService(draft as ComfyService));
              await view.refresh();
              onClose();
            })
          }
        >
          {uiText('保存服务')}
        </Button>
      </div>
    </Modal>
  );
}
