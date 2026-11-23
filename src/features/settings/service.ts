import { readPromptLanguage, savePromptLanguage } from '../prompts/prompt-language';
import { supportsModelCapability } from '../../shared/model-capabilities';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { StylePresetService } from '../styles/service';
import { cloudKey, isBootRetryActive, type CloudRuntime } from '../cloud/types';
import { generationDefaults, validateGenerationSettings } from './video-settings';
import { registeredModels, pluginSources } from '../comfy/source-catalog';
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Provider,
  type ComfyService,
  type Settings,
  type HeaderConfig,
  type ModelRef,
  type Workflow,
  type Project,
  type ImageGenerationTarget,
} from '../../shared/domain';
import { SettingsCredentials, type SecretStore } from './credentials';
import { fetchAvailableModels } from './model-discovery';
import { availableModelChoices } from '../../shared/model-selection';
import { selectImageGenerationTarget } from '../../shared/image-generation';
import { validateImageGenerationTarget, validateImageModelOptions } from './image-generation';

export { MASK, type SecretStore } from './credentials';

function checkUrl(raw: string) {
  const url = new URL(raw);
  assert(
    ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password,
    'INVALID_URL',
    '请输入有效的 HTTP(S) 接口地址。',
  );
  return raw.replace(/\/+$/, '');
}

// 保留设置模块的统一入口，协调配置校验、凭据处理与持久化；网络协议由专用模块负责。
export class SettingsService {
  private credentials: SettingsCredentials;

  constructor(
    private db: StudioDb,
    private mediaRoot: string,
    secrets: SecretStore,
    private colabEndpoint?: () => string | undefined,
  ) {
    this.credentials = new SettingsCredentials(secrets);
  }

  async fetchModels(input: {
    id?: string;
    baseUrl: string;
    apiKey?: string;
    headers: HeaderConfig[];
    clearKey?: boolean;
  }): Promise<string[]> {
    const baseUrl = checkUrl(input.baseUrl);
    if (input.id) this.db.require<Provider>('provider', input.id);
    const apiKey = this.credentials.resolveProviderDraftKey(input);
    const headers = this.credentials.resolveDraftHeaders(input.id, input.headers);
    return fetchAvailableModels(baseUrl, apiKey, headers);
  }

  saveProvider(
    input: Partial<Provider> &
      Pick<Provider, 'name' | 'baseUrl' | 'headers' | 'models' | 'enabled'> & {
        clearKey?: boolean;
      },
  ): Provider {
    assert(input.name.trim(), 'INVALID_NAME');
    validateImageModelOptions(input);
    const id = input.id ?? randomUUID();
    this.credentials.validateHeaders(id, input.headers);
    assert(
      input.apiType === undefined ||
        input.apiType === 'chat-completions' ||
        input.apiType === 'responses',
      'INVALID_API_TYPE',
      '请选择有效的 LLM 接口类型。',
    );
    const baseUrl = checkUrl(input.baseUrl);
    if (input.id)
      assert(
        this.db.require<Provider>('provider', id).revision === input.revision,
        'REVISION_CONFLICT',
        '配置已更新，请重新打开后修改。',
      );
    return this.db.transaction(() => {
      const { clearKey, ...fields } = input;
      const value = {
        ...fields,
        apiType: input.apiType ?? 'chat-completions',
        id,
        baseUrl,
        apiKey: this.credentials.storeProviderKey(id, input.apiKey ?? '', clearKey),
        headers: this.credentials.storeHeaders(id, input.headers),
      };
      return this.db.put('provider', id, value, input.id ? input.revision : 0).data as Provider;
    });
  }
  resolveProvider(id: string): Provider {
    const provider = this.db.require<Provider>('provider', id);
    assert(provider.enabled, 'PROVIDER_DISABLED');
    return {
      ...provider,
      apiKey: this.credentials.resolveProviderKey(id),
      headers: this.credentials.resolveHeaders(id, provider.headers),
    };
  }
  resolveModel(projectRef?: ModelRef) {
    const settings = this.list();
    let modelRef = projectRef ?? settings.defaultModelRef;
    if (!modelRef) {
      const candidates = availableModelChoices(settings.providers);
      assert(candidates.length, 'MODEL_NOT_CONFIGURED', '请在设置中添加并启用 LLM 提供商和模型。');
      assert(
        candidates.length === 1,
        'MODEL_SELECTION_REQUIRED',
        '系统已配置多个 LLM 模型，请在设置中指定默认模型，或在项目设置中选择模型。',
      );
      modelRef = { providerId: candidates[0].provider.id, modelId: candidates[0].model.id };
    }
    const selectedProvider = settings.providers.find(
      (provider) => provider.id === modelRef.providerId,
    );
    assert(
      selectedProvider?.enabled &&
        selectedProvider.models.some(
          (model) =>
            model.id === modelRef.modelId &&
            supportsModelCapability(model, 'text') &&
            model.model.trim(),
        ),
      'MODEL_UNAVAILABLE',
      projectRef
        ? '项目指定的模型不可用，请在项目设置中重新选择 LLM。'
        : '默认模型不可用，请在设置中重新指定默认模型。',
    );
    const provider = this.resolveProvider(modelRef.providerId);
    const model = provider.models.find(
      (configuredModel) => configuredModel.id === modelRef.modelId,
    )!;
    return { provider, model };
  }
  saveComfyService(
    input: Partial<ComfyService> & Pick<ComfyService, 'name' | 'baseUrl' | 'headers' | 'enabled'>,
    allowCloudEdit = false,
  ): ComfyService {
    assert(input.name.trim(), 'INVALID_NAME');
    const id = input.id ?? randomUUID();
    this.credentials.validateHeaders(id, input.headers);
    assert(!input.colab, 'CLOUD_SERVICE_READONLY', 'Colab 连接由云 GPU 设置管理。');
    if (input.cloud) {
      assert(
        input.cloud.provider === 'xiangong' &&
          typeof input.cloud.instanceId === 'string' &&
          input.cloud.instanceId.trim(),
        'INVALID_CLOUD_BINDING',
      );
      this.db.require('cloud_account', input.cloud.accountId);
    }
    if (input.id) {
      const existingService = this.db.require<ComfyService>('comfy_service', input.id);
      assert(!existingService.deletedAt, 'SERVICE_REMOVED', '此服务已删除。');
      assert(
        !existingService.cloud || allowCloudEdit,
        'CLOUD_SERVICE_READONLY',
        '云 GPU 连接由云 GPU 管理，不支持在这里编辑。',
      );
      assert(
        !existingService.runningHub && !existingService.colab,
        'CLOUD_SERVICE_READONLY',
        '此连接由云 GPU 设置管理。',
      );
    }
    const baseUrl = checkUrl(input.baseUrl);
    if (input.id)
      assert(
        this.db.require<ComfyService>('comfy_service', id).revision === input.revision,
        'REVISION_CONFLICT',
        '配置已更新，请重新打开后修改。',
      );
    return this.db.transaction(
      () =>
        this.db.put(
          'comfy_service',
          id,
          { ...input, id, baseUrl, headers: this.credentials.storeHeaders(id, input.headers) },
          input.id ? input.revision : 0,
        ).data as ComfyService,
    );
  }
  removeComfyService(input: { serviceId: string; revision: number }) {
    const service = this.db.require<ComfyService>('comfy_service', input.serviceId);
    assert(service.revision === input.revision, 'REVISION_CONFLICT', '服务已更新，请刷新后重试。');
    assert(!service.deletedAt, 'SERVICE_REMOVED');
    const relatedServiceIds = new Set(
      service.cloud
        ? this.db
            .list<ComfyService>('comfy_service')
            .filter(
              (connection) =>
                connection.cloud && cloudKey(connection.cloud) === cloudKey(service.cloud!),
            )
            .map((connection) => connection.id)
        : [service.id],
    );
    assert(
      !this.db
        .list<import('../../shared/domain').Job>('job')
        .some(
          (job) =>
            !!job.snapshot.serviceId &&
            relatedServiceIds.has(job.snapshot.serviceId) &&
            !['succeeded', 'failed', 'interrupted'].includes(job.status),
        ),
      'SERVICE_BUSY',
      '此服务仍有未完成任务，请先完成或取消任务再删除。',
    );
    if (service.cloud) {
      const runtime = this.db.get<CloudRuntime>('cloud_runtime', cloudKey(service.cloud))?.data;
      assert(
        !runtime?.operation &&
          !runtime?.shutdownRequested &&
          !runtime?.cancellingTasks &&
          !isBootRetryActive(runtime),
        'CLOUD_COMMAND_PENDING',
        '实例操作尚未完成，请先完成或取消操作再删除连接。',
      );
    }
    return this.db.transaction(() => {
      this.db.put(
        'comfy_service',
        service.id,
        { ...service, deletedAt: new Date().toISOString(), enabled: false },
        service.revision,
      );
      if (this.list().activeComfyServiceId === service.id)
        this.db.put('preference', 'active-comfy-service', { value: undefined });
      return { removed: true };
    });
  }
  resolveComfyForManagement(id: string): ComfyService {
    const service = this.db.require<ComfyService>('comfy_service', id);
    assert(!service.deletedAt, 'SERVICE_REMOVED', '此连接已删除，请重新选择 ComfyUI 服务。');
    return {
      ...service,
      baseUrl: service.colab ? (this.colabEndpoint?.() ?? '') : service.baseUrl,
      headers: this.credentials.resolveHeaders(id, service.headers),
    };
  }
  resolveComfy(id: string): ComfyService {
    const service = this.resolveComfyForManagement(id);
    assert(service.enabled, 'SERVICE_DISABLED', '此 ComfyUI 服务已停用，请选择其他服务。');
    return service;
  }
  setActiveComfyService(input: { serviceId?: string }) {
    const serviceId = input.serviceId || undefined;
    if (serviceId) this.resolveComfy(serviceId);
    this.db.put('preference', 'active-comfy-service', { value: serviceId });
    return { serviceId };
  }
  generationServiceId(workflowServiceId?: string, taskServiceId?: string) {
    const selectedServiceId = this.db.get<{ value?: string }>('preference', 'active-comfy-service')
      ?.data.value;
    const serviceId = resolveComfyServiceId(selectedServiceId, workflowServiceId, taskServiceId);
    assert(
      serviceId,
      'COMFY_SERVICE_REQUIRED',
      '请设置系统默认 ComfyUI 服务，或为工作流指定服务。',
    );
    const service = this.resolveComfy(serviceId);
    if (service?.cloud) {
      const runtime = this.db.get<CloudRuntime>('cloud_runtime', cloudKey(service.cloud))?.data;
      assert(!runtime?.cancellingTasks, 'CLOUD_STOPPING', '正在取消此实例任务并关机，请稍后提交。');
      const operation = runtime?.operation;
      assert(
        !operation || operation.kind === 'boot',
        'CLOUD_STOPPING',
        '实例正在关机，请等待操作完成后再提交。',
      );
    }
    return serviceId;
  }
  generationTarget(workflowServiceId?: string, taskServiceId?: string) {
    const service = this.db.get<ComfyService>(
      'comfy_service',
      this.generationServiceId(workflowServiceId, taskServiceId),
    )?.data;
    if (!service) return undefined;
    return {
      provider:
        service.cloud?.provider ??
        (service.colab
          ? ('colab' as const)
          : service.runningHub
            ? ('runninghub' as const)
            : ('comfyui' as const)),
      serviceName: service.name,
      baseUrl: service.baseUrl,
      accountId: service.colab?.accountId ?? service.cloud?.accountId,
      workspaceId: service.colab?.workspaceId,
      instanceId: service.cloud?.instanceId,
    };
  }
  setDefaultModel(ref: ModelRef) {
    const provider = this.db.require<Provider>('provider', ref.providerId);
    assert(
      provider.models.some(
        (model) => model.id === ref.modelId && supportsModelCapability(model, 'text'),
      ),
      'MODEL_NOT_FOUND',
    );
    this.db.put('preference', 'default-model', { value: ref });
    return ref;
  }
  setGenerationDefaults(input: import('../../shared/domain').VideoGenerationSettings) {
    const value = validateGenerationSettings(this.db, input);
    this.db.put('preference', 'generation-defaults', { value });
    return value;
  }
  setImageGenerationDefaults(input?: ImageGenerationTarget) {
    const value = validateImageGenerationTarget(this.db, input);
    this.db.put('preference', 'image-generation-defaults', { value });
    return value;
  }
  setSpeechWorkflow(input: { workflowId: string }) {
    const workflow = this.db.require<Workflow>('workflow', input.workflowId);
    assert(
      workflow.enabled && workflow.outputType === 'audio',
      'INVALID_WORKFLOW',
      '请选择已启用的语音工作流。',
    );
    this.db.put('preference', 'speech-workflow', { value: workflow.id });
    return { workflowId: workflow.id };
  }
  resolveImageGeneration(
    project: Pick<Project, 'imageGeneration' | 'imageWorkflowId'>,
    override?: ImageGenerationTarget,
  ) {
    const target = selectImageGenerationTarget(project, this.list(), override);
    assert(
      target,
      'IMAGE_GENERATION_NOT_CONFIGURED',
      '请在图片生成设置或项目设置中选择 API 图片模型或 ComfyUI 图片工作流。',
    );
    const validated = validateImageGenerationTarget(this.db, target)!;
    if (validated.source === 'workflow') {
      return {
        source: 'workflow' as const,
        workflow: this.db.require<Workflow>('workflow', validated.workflowId),
      };
    }
    const provider = this.resolveProvider(validated.modelRef.providerId);
    const model = provider.models.find((candidate) => candidate.id === validated.modelRef.modelId)!;
    return { source: 'openai' as const, provider, model, size: validated.size };
  }
  /** H3 提示词是否由 LLM 改写；关闭时直接按固定规则转换分镜内容。 */
  setH3UseLlm(enabled: boolean) {
    assert(typeof enabled === 'boolean', 'INVALID_SETTING', '请选择是否使用 LLM。');
    this.db.put('preference', 'h3-use-llm', { value: enabled });
    return enabled;
  }
  /** H3 写法最终提示词的编写语言（设置 → 视频生成 → H3 提示词）：只写一种或两种语言。 */
  setPromptLanguage(language: unknown) {
    return savePromptLanguage(this.db, language);
  }
  h3UseLlm() {
    return this.db.get<{ value?: boolean }>('preference', 'h3-use-llm')?.data.value ?? true;
  }
  setMediaRoot(root: string) {
    this.mediaRoot = root;
    this.db.put('preference', 'media-root', { value: root });
    return root;
  }
  list(): Settings {
    const services = this.db
      .list<ComfyService>('comfy_service')
      .filter((service) => !service.deletedAt);
    const workflows = this.db.list<Workflow>('workflow');
    return {
      registeredModels: registeredModels(this.db),
      pluginSources: pluginSources(this.db),
      speechWorkflowId: this.db.get<{ value: string }>('preference', 'speech-workflow')?.data.value,
      imageGenerationDefaults: this.db.get<{ value?: ImageGenerationTarget }>(
        'preference',
        'image-generation-defaults',
      )?.data.value,
      stylePresets: new StylePresetService(this.db).list(),
      inspections: this.db.list('workflow_inspection'),
      activeComfyServiceId: this.db.get<{ value?: string }>('preference', 'active-comfy-service')
        ?.data.value,
      generationDefaults: generationDefaults(this.db),
      providers: this.db.list('provider'),
      services,
      cloudConnections: Object.fromEntries(
        services
          .filter((service) => service.cloud)
          .map((service) => {
            const binding = service.cloud!;
            const runtime = this.db.get<CloudRuntime>('cloud_runtime', cloudKey(binding))?.data;
            const account = this.db.get<{ name: string }>('cloud_account', binding.accountId)?.data;
            return [
              service.id,
              {
                accountName: account?.name ?? '仙宫云',
                instanceId: binding.instanceId,
                gpuModel: runtime?.instance?.gpuModel,
                status: runtime?.instance?.status,
              },
            ];
          }),
      ),
      workflows: workflows.filter((workflow) => workflow.enabled),
      defaultModelRef: this.db.get<{ value: ModelRef }>('preference', 'default-model')?.data.value,
      mediaRoot:
        this.db.get<{ value: string }>('preference', 'media-root')?.data.value ?? this.mediaRoot,
      h3UseLlm: this.h3UseLlm(),
      promptLanguage: readPromptLanguage(this.db),
    };
  }
}
