/**
 * RunningHub 平台设置：保存 API Key 和显存档位，并维护一个对应的执行服务，让它出现在“执行位置”中。
 * 工作流按各自的 RunningHub 工作流 ID 获取和提交，与 ComfyUI 工作流一样绑定参数、适配生成方式。
 * 平台按任务排队计费，没有开机、关机等实例操作。
 */
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { MASK, type SecretStore } from '../settings/service';
import { assert, type ComfyService, type Entity } from '../../shared/domain';
import { RUNNINGHUB_BASE_URL, RunningHubClient } from './runninghub-client';
import type { RunningHubInstanceType } from './runninghub-types';

const SETTINGS_ID = 'runninghub';
const KEY_SECRET = 'runninghub:apiKey';

export interface RunningHubSettings extends Entity {
  hasKey: boolean;
  instanceType: RunningHubInstanceType;
  /** 对应的执行服务；保存设置时创建，之后保持同一个编号。 */
  serviceId: string;
}

export class RunningHubService {
  constructor(
    private db: StudioDb,
    private secrets: SecretStore,
    private notify: (event: unknown) => void,
    private clientFactory: (
      apiKey: string,
      options: ConstructorParameters<typeof RunningHubClient>[1],
    ) => RunningHubClient = (apiKey, options) => new RunningHubClient(apiKey, options),
  ) {}

  get(): RunningHubSettings | undefined {
    return this.db.get<RunningHubSettings>('runninghub_settings', SETTINGS_ID)?.data;
  }

  /** 保存前用账户接口验证 API Key；留空或占位符表示沿用已保存的 Key。 */
  async save(input: { revision?: number; apiKey?: string; instanceType: RunningHubInstanceType }) {
    const old = this.get();
    if (old)
      assert(old.revision === input.revision, 'REVISION_CONFLICT', '设置已更新，请重新打开。');
    const supplied = input.apiKey?.trim();
    const apiKey = supplied && supplied !== MASK ? supplied : this.secrets.get(KEY_SECRET);
    assert(apiKey, 'RUNNINGHUB_KEY_REQUIRED', '请填写 RunningHub API Key。');
    assert(
      ['default', 'plus', 'ultra'].includes(input.instanceType),
      'INVALID_INSTANCE_TYPE',
      '请选择显存档位。',
    );
    await this.clientFactory(apiKey, {}).accountStatus();
    const saved = this.db.transaction(() => {
      const serviceId = old?.serviceId ?? randomUUID();
      const existingService = this.db.get<ComfyService>('comfy_service', serviceId)?.data;
      this.db.put(
        'comfy_service',
        serviceId,
        {
          ...existingService,
          id: serviceId,
          name: existingService?.name ?? 'RunningHub',
          baseUrl: RUNNINGHUB_BASE_URL,
          headers: [],
          enabled: true,
          deletedAt: undefined,
          runningHub: true,
        },
        existingService?.revision ?? 0,
      );
      this.secrets.set(KEY_SECRET, apiKey);
      return this.db.put<Omit<RunningHubSettings, keyof Entity>>(
        'runninghub_settings',
        SETTINGS_ID,
        { hasKey: true, instanceType: input.instanceType, serviceId },
        old?.revision ?? 0,
      ).data as RunningHubSettings;
    });
    this.notify({ type: 'cloud.updated' });
    return saved;
  }

  /** 卡片上显示的账户与队列信息；两项分别查询，一项失败不影响另一项。 */
  async status() {
    const settings = this.get();
    if (!settings) return { configured: false as const };
    const client = this.clientFactory(this.secrets.get(KEY_SECRET), {});
    const [account, queue] = await Promise.allSettled([
      client.accountStatus(),
      client.queueStatus(),
    ]);
    return {
      configured: true as const,
      account: account.status === 'fulfilled' ? account.value : undefined,
      queue: queue.status === 'fulfilled' ? queue.value : undefined,
      error:
        account.status === 'rejected'
          ? String((account.reason as Error)?.message ?? account.reason)
          : undefined,
    };
  }

  /** 按 RunningHub 工作流 ID 获取 API 格式工作流，供工作流编辑器绑定参数。 */
  async fetchWorkflow(workflowId: string) {
    const id = workflowId.trim();
    assert(/^\d+$/.test(id), 'INVALID_WORKFLOW_ID', 'RunningHub 工作流 ID 应为一串数字。');
    return { workflowId: id, template: await this.client().getWorkflow(id) };
  }

  /**
   * 任务执行用的客户端：按当前显存档位提交到指定的 RunningHub 工作流。
   * 不传工作流 ID 时只能用于账户查询和获取工作流。
   */
  client(workflowId?: string): RunningHubClient {
    const settings = this.get();
    assert(settings, 'RUNNINGHUB_NOT_CONFIGURED', '请先在云 GPU 中配置 RunningHub。');
    const apiKey = this.secrets.get(KEY_SECRET);
    assert(apiKey, 'RUNNINGHUB_KEY_REQUIRED', '请在云 GPU 中重新填写 RunningHub API Key。');
    return this.clientFactory(apiKey, { workflowId, instanceType: settings.instanceType });
  }
}
