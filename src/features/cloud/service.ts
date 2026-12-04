import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  StudioError,
  type ComfyService,
  type Job,
  type HeaderConfig,
} from '../../shared/domain';
import type { XiangongLibraryChange } from '../../shared/colab-library';
import { SettingsService, MASK, type SecretStore } from '../settings/service';
import { ComfyClient } from '../jobs/comfy-client';
import type { ModelDependency } from '../workflows/model-dependencies';
import { XiangongClient } from './xiangong-client';
import {
  XiangongComfyManager,
  type XiangongGenerationRequest,
  type XiangongSshConnector,
} from './xiangong-comfy-manager';
import {
  cloudKey,
  isBootRetryActive,
  type CloudAccount,
  type CloudBinding,
  type CloudRuntime,
  type CloudHealth,
} from './types';
import {
  listCloudSessions,
  recordCloudSessionEnd,
  recordCloudSessionStart,
} from './session-tracker';

const terminal = (job: Job) => ['succeeded', 'failed', 'interrupted'].includes(job.status);
export class CloudService {
  private pauseTasks?: (serviceIds: string[]) => Promise<() => void>;
  setTaskPauser(pause: (serviceIds: string[]) => Promise<() => void>) {
    this.pauseTasks = pause;
  }
  private locks = new Map<string, Promise<unknown>>();
  private bootTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;
  private bootEpochs = new Map<string, number>();
  private comfy: XiangongComfyManager;
  constructor(
    private db: StudioDb,
    private settings: SettingsService,
    private secrets: SecretStore,
    private notify: (event: unknown) => void,
    private clientFactory: (token: string) => XiangongClient = (token) => new XiangongClient(token),
    sshConnector?: XiangongSshConnector,
  ) {
    this.comfy = new XiangongComfyManager(
      db,
      settings,
      notify,
      (binding) => this.client(binding.accountId).getSshConfig(binding.instanceId),
      sshConnector,
    );
    for (const saved of db.list<CloudRuntime>('cloud_runtime'))
      if (saved.cancellingTasks) {
        const ids = new Set(
          db
            .list<ComfyService>('comfy_service')
            .filter((s) => s.cloud && cloudKey(s.cloud) === saved.id)
            .map((s) => s.id),
        );
        for (const job of db.list<Job>('job'))
          if (job.snapshot.serviceId && ids.has(job.snapshot.serviceId) && !terminal(job))
            db.put('job', job.id, { ...job, cancelRequested: true });
        db.put('cloud_runtime', saved.id, {
          ...saved,
          cancellingTasks: false,
          error: '取消任务及关机流程已中断，请核对实例后重试。',
        });
      }
    for (const saved of db.list<CloudRuntime>('cloud_runtime'))
      if (isBootRetryActive(saved))
        db.put('cloud_runtime', saved.id, {
          ...saved,
          bootRetry: { ...saved.bootRetry!, status: 'stopped', nextAttemptAt: undefined },
          error: '应用已重启，自动重试开机已停止；仍在等待的任务会重新开机。',
        });
  }
  private client(accountId: string) {
    this.db.require<CloudAccount>('cloud_account', accountId);
    const token = this.secrets.get(`cloud:${accountId}:token`);
    assert(token, 'CLOUD_TOKEN_REQUIRED', '请配置仙宫云访问令牌。');
    return this.clientFactory(token);
  }
  private binding(serviceId: string) {
    const service = this.settings.resolveComfyForManagement(serviceId);
    assert(
      service.cloud?.provider === 'xiangong',
      'CLOUD_NOT_CONNECTED',
      '此服务未关联仙宫云实例。',
    );
    return service.cloud;
  }
  private state(binding: CloudBinding): CloudRuntime {
    return (
      this.db.get<CloudRuntime>('cloud_runtime', cloudKey(binding))?.data ?? {
        id: cloudKey(binding),
        revision: 0,
        createdAt: '',
        updatedAt: '',
        accountId: binding.accountId,
        instanceId: binding.instanceId,
        events: [],
      }
    );
  }
  private update(binding: CloudBinding, patch: Partial<CloudRuntime>, message?: string) {
    const old = this.state(binding),
      events = message
        ? [...old.events, { at: new Date().toISOString(), message }].slice(-30)
        : old.events;
    const value = this.db.put('cloud_runtime', cloudKey(binding), {
      ...old,
      ...patch,
      events,
    }).data;
    this.notify({ type: 'cloud.updated' });
    return value;
  }
  private async locked<T>(binding: CloudBinding, run: () => Promise<T>): Promise<T> {
    const key = cloudKey(binding),
      previous = this.locks.get(key) ?? Promise.resolve(),
      task = previous.catch(() => {}).then(run);
    this.locks.set(key, task);
    try {
      return await task;
    } finally {
      if (this.locks.get(key) === task) this.locks.delete(key);
    }
  }
  async lookupAccountName(input: { id?: string; token?: string }) {
    if (input.id) this.db.require<CloudAccount>('cloud_account', input.id);
    const supplied = input.token?.trim(),
      token =
        supplied && supplied !== MASK
          ? supplied.replace(/^Bearer\s+/i, '')
          : input.id
            ? this.secrets.get(`cloud:${input.id}:token`)
            : '';
    assert(token, 'CLOUD_TOKEN_REQUIRED', '请填写仙宫云访问令牌。');
    return { name: await this.clientFactory(token).accountName() };
  }
  private platformAccount() {
    return this.db
      .list<CloudAccount>('cloud_account')
      .filter((a) => a.provider === 'xiangong')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
  }
  async savePlatformSettings(input: {
    id?: string;
    revision?: number;
    name?: string;
    token?: string;
  }) {
    const old = this.platformAccount(),
      id = old?.id ?? 'cloud-platform:xiangong';
    if (old) assert(old.revision === input.revision, 'REVISION_CONFLICT');
    const supplied = input.token?.trim(),
      token =
        supplied && supplied !== MASK
          ? supplied.replace(/^Bearer\s+/i, '')
          : this.secrets.get(`cloud:${id}:token`);
    assert(token, 'CLOUD_TOKEN_REQUIRED', '请填写仙宫云访问令牌。');
    const name = input.name?.trim() || (await this.clientFactory(token).accountName());
    return this.db.transaction(() => {
      const current = this.platformAccount();
      assert(current?.id === old?.id && current?.revision === old?.revision, 'REVISION_CONFLICT');
      const saved = this.db.put(
        'cloud_account',
        id,
        { provider: 'xiangong' as const, name, hasToken: true },
        old?.revision ?? 0,
      ).data;
      this.secrets.set(`cloud:${id}:token`, token);
      return saved;
    });
  }

  list() {
    return {
      platform: { provider: 'xiangong' as const, account: this.platformAccount() },
      accounts: this.db.list<CloudAccount>('cloud_account'),
      runtimes: this.db.list<CloudRuntime>('cloud_runtime'),
      health: this.db.list<CloudHealth>('cloud_health'),
      services: this.settings.list().services.filter((s) => s.cloud),
      comfyStates: this.comfy.listStates(),
      sessions: listCloudSessions(this.db, { provider: 'xiangong', limit: 50 }),
      jobs: this.db
        .list<Job>('job')
        .filter(
          (j) =>
            j.snapshot.execution?.provider === 'xiangong' ||
            (j.snapshot.serviceId &&
              this.db.get<ComfyService>('comfy_service', j.snapshot.serviceId)?.data.cloud),
        )
        .reverse(),
    };
  }
  async instances(accountId: string) {
    return this.client(accountId).list();
  }
  async connect(input: {
    accountId: string;
    instanceId: string;
    name: string;
    baseUrl: string;
    headers: HeaderConfig[];
    autoShutdown: boolean;
  }) {
    const remote = await this.client(input.accountId).get(input.instanceId);
    assert(remote.id === input.instanceId, 'CLOUD_INVALID_RESPONSE');
    const cloud: CloudBinding = {
      provider: 'xiangong',
      accountId: input.accountId,
      instanceId: input.instanceId,
      autoShutdown: input.autoShutdown,
    };
    const saved = this.settings.saveComfyService({
      name: input.name,
      baseUrl: input.baseUrl,
      headers: input.headers,
      enabled: true,
      cloud,
    });
    this.update(cloud, { instance: remote, checkedAt: new Date().toISOString() });
    if (remote.status === 'running') {
      recordCloudSessionStart(this.db, {
        provider: 'xiangong',
        targetKey: cloudKey(cloud),
        instanceId: remote.id,
        serviceId: saved.id,
        label: remote.gpuModel ?? remote.name,
        unitPricePerHour: remote.pricePerHour,
        priceUnit: 'CNY',
      });
    }
    return saved;
  }
  async updateConnection(input: {
    serviceId: string;
    revision: number;
    name: string;
    baseUrl: string;
    headers: HeaderConfig[];
    comfyDir?: string;
  }) {
    const binding = this.binding(input.serviceId);
    return this.locked(binding, async () => {
      const state = this.state(binding);
      assert(
        !state.operation &&
          !state.shutdownRequested &&
          !state.cancellingTasks &&
          !isBootRetryActive(state),
        'CLOUD_COMMAND_PENDING',
        '请先完成或取消实例操作，再修改连接。',
      );
      assert(
        !this.busy(binding) && !this.comfy.isBusy(binding),
        'CLOUD_BUSY',
        '此实例仍有未完成任务，请先完成或取消任务，再修改连接。',
      );
      const current = this.db.require<ComfyService>('comfy_service', input.serviceId);
      assert(
        current.revision === input.revision,
        'REVISION_CONFLICT',
        '连接配置已更新，请重新打开后修改。',
      );
      const trimmedComfyDir = input.comfyDir?.trim() || undefined;
      const nextCloud = current.cloud
        ? { ...current.cloud, comfyDir: trimmedComfyDir }
        : current.cloud;
      const saved = this.settings.saveComfyService(
        {
          ...current,
          name: input.name,
          baseUrl: input.baseUrl,
          headers: input.headers,
          cloud: nextCloud,
        },
        true,
      );
      if (trimmedComfyDir !== current.cloud?.comfyDir && nextCloud) {
        this.comfy.onConfigChanged(nextCloud);
      }
      this.db.put('cloud_health', `cloud-health:${saved.id}`, {
        serviceId: saved.id,
        ready: false,
        message: '连接已更新，请测试连接。',
        checkedAt: new Date().toISOString(),
      });
      this.notify({ type: 'cloud.updated' });
      return saved;
    });
  }
  private services(binding: CloudBinding) {
    return this.settings
      .list()
      .services.filter((s) => s.cloud && cloudKey(s.cloud) === cloudKey(binding));
  }
  private busy(binding: CloudBinding) {
    const ids = new Set(this.services(binding).map((s) => s.id));
    return this.db
      .list<Job>('job')
      .some((j) => !!j.snapshot.serviceId && ids.has(j.snapshot.serviceId) && !terminal(j));
  }
  private async refreshInstance(binding: CloudBinding) {
    try {
      const instance = await this.client(binding.accountId).get(binding.instanceId);
      assert(!this.disposed, 'CLOUD_STOPPED');
      const old = this.state(binding);
      assert(instance.id === binding.instanceId, 'CLOUD_INVALID_RESPONSE');
      const completed =
        old.operation &&
        (old.operation.kind === 'boot'
          ? instance.status === 'running'
          : instance.status === 'shutdown' &&
            (old.operation.kind !== 'release' || instance.gpuReleased === true));
      if (instance.status === 'running') {
        recordCloudSessionStart(this.db, {
          provider: 'xiangong',
          targetKey: cloudKey(binding),
          instanceId: instance.id,
          serviceId: this.services(binding)[0]?.id,
          label: instance.gpuModel ?? instance.name,
          unitPricePerHour: instance.pricePerHour,
          priceUnit: 'CNY',
        });
      } else if (['shutdown', 'destroyed', 'freeze'].includes(instance.status)) {
        this.comfy.onInstanceStopped(binding);
        recordCloudSessionEnd(this.db, cloudKey(binding), {
          unitPricePerHour: instance.pricePerHour,
          priceUnit: 'CNY',
        });
      }
      return this.update(
        binding,
        {
          instance,
          checkedAt: new Date().toISOString(),
          error: undefined,
          ...(completed
            ? {
                operation: undefined,
                ...(old.operation?.kind === 'boot'
                  ? {}
                  : { shutdownRequested: false, shutdownRequestId: undefined }),
              }
            : {}),
        },
        completed ? '实例操作已完成' : undefined,
      );
    } catch (e) {
      if (!this.disposed)
        this.update(binding, {
          error: e instanceof StudioError ? e.message : '无法读取实例状态。',
        });
      throw e;
    }
  }
  async refresh(serviceId: string) {
    const binding = this.binding(serviceId);
    return this.locked(binding, async () => {
      const runtime = await this.refreshInstance(binding);
      let ready = false,
        message = '等待实例运行';
      if (runtime.instance?.status === 'running') {
        try {
          await new ComfyClient(this.settings.resolveComfyForManagement(serviceId)).ping();
          ready = true;
          message = 'ComfyUI 已就绪';
        } catch {
          message = 'ComfyUI 尚未就绪，请检查启动进程、访问地址和认证。';
        }
      }
      this.db.put('cloud_health', `cloud-health:${serviceId}`, {
        serviceId,
        ready,
        message,
        checkedAt: new Date().toISOString(),
      });
      return { runtime, ready, message };
    });
  }
  private async command(binding: CloudBinding, kind: 'boot' | 'shutdown' | 'release') {
    this.update(
      binding,
      { operation: { kind, at: new Date().toISOString(), uncertain: true }, error: undefined },
      kind === 'boot'
        ? '发送开机命令'
        : kind === 'release'
          ? '发送关机并释放 GPU 命令'
          : '发送关机保留 GPU 命令',
    );
    try {
      const client = this.client(binding.accountId);
      if (kind === 'boot') await client.boot(binding.instanceId);
      else await client.shutdown(binding.instanceId, kind === 'release');
      if (this.disposed) return;
      const current = this.state(binding);
      if (kind === 'boot') {
        recordCloudSessionStart(this.db, {
          provider: 'xiangong',
          targetKey: cloudKey(binding),
          instanceId: binding.instanceId,
          serviceId: this.services(binding)[0]?.id,
          label: current.instance?.gpuModel ?? current.instance?.name,
          unitPricePerHour: current.instance?.pricePerHour,
          priceUnit: 'CNY',
        });
      } else {
        this.comfy.onInstanceStopped(binding, true);
        recordCloudSessionEnd(this.db, cloudKey(binding), {
          unitPricePerHour: current.instance?.pricePerHour,
          priceUnit: 'CNY',
        });
      }
      this.update(binding, {
        operation: { ...current.operation!, uncertain: false },
        ...(kind === 'boot' ? {} : { shutdownRequested: false }),
      });
    } catch (e) {
      if (this.disposed) throw e;
      const error =
        e instanceof StudioError
          ? e
          : new StudioError('CLOUD_COMMAND_UNCERTAIN', '命令结果未确认。');
      this.update(
        binding,
        {
          error: error.message,
          ...(error.code === 'CLOUD_COMMAND_UNCERTAIN'
            ? {}
            : { operation: undefined, ...(kind === 'boot' ? {} : { shutdownRequested: false }) }),
        },
        error.message,
      );
      throw error;
    }
  }
  async boot(serviceId: string) {
    const binding = this.binding(serviceId);
    return this.locked(binding, async () => {
      assert(
        !isBootRetryActive(this.state(binding)),
        'CLOUD_BOOT_RETRY_ACTIVE',
        '高级开机正在进行，请先取消。',
      );
      this.update(binding, { bootRetry: undefined });
      const state = await this.refreshInstance(binding);
      if (state.instance?.status === 'running' || state.instance?.status === 'booting')
        return state;
      assert(!state.operation, 'CLOUD_COMMAND_PENDING', '上一条命令尚未完成，请刷新状态后再操作。');
      assert(
        state.instance?.status === 'shutdown',
        'CLOUD_NOT_STOPPED',
        '当前实例状态不支持开机。',
      );
      await this.command(binding, 'boot');
      return this.state(binding);
    });
  }

  private clearBootTimer(binding: CloudBinding) {
    const key = cloudKey(binding),
      timer = this.bootTimers.get(key);
    if (timer) clearTimeout(timer);
    this.bootTimers.delete(key);
  }
  private queueBootAttempt(binding: CloudBinding, id: string, delay: number) {
    this.clearBootTimer(binding);
    if (this.disposed) return;
    this.bootTimers.set(
      cloudKey(binding),
      setTimeout(() => {
        this.bootTimers.delete(cloudKey(binding));
        void this.runBootAttempt(binding, id).catch(() => {});
      }, delay),
    );
  }
  private retryCurrent(binding: CloudBinding, id: string) {
    return (
      !this.disposed &&
      this.state(binding).bootRetry?.id === id &&
      isBootRetryActive(this.state(binding))
    );
  }
  async advancedBoot(serviceId: string) {
    const binding = this.binding(serviceId),
      key = cloudKey(binding),
      epoch = this.bootEpochs.get(key) ?? 0;
    if (isBootRetryActive(this.state(binding))) return this.state(binding);
    return this.locked(binding, async () => {
      assert(!this.disposed, 'CLOUD_STOPPED');
      const state = this.state(binding);
      if ((this.bootEpochs.get(key) ?? 0) !== epoch) return state;
      if (isBootRetryActive(state)) return state;
      assert(!state.operation, 'CLOUD_COMMAND_PENDING', '上一条命令尚未完成，请先刷新状态。');
      assert(
        !state.shutdownRequested,
        'CLOUD_SHUTDOWN_SCHEDULED',
        '请先取消完成后关机，再开启高级开机。',
      );
      const id = randomUUID(),
        value = this.update(
          binding,
          { bootRetry: { id, serviceId, attempts: 0, status: 'attempting' }, error: undefined },
          '开始高级开机：无 GPU 时每 3 秒重试',
        );
      this.queueBootAttempt(binding, id, 0);
      return value;
    });
  }
  cancelBoot(serviceId: string) {
    const binding = this.binding(serviceId),
      state = this.state(binding),
      key = cloudKey(binding);
    this.bootEpochs.set(key, (this.bootEpochs.get(key) ?? 0) + 1);
    this.clearBootTimer(binding);
    if (!isBootRetryActive(state)) return state;
    return this.update(
      binding,
      {
        bootRetry: {
          ...state.bootRetry!,
          status: 'cancelled',
          nextAttemptAt: undefined,
          endedAt: new Date().toISOString(),
        },
      },
      '已取消后续开机尝试，已发出的命令仍以平台状态为准',
    );
  }
  private async runBootAttempt(binding: CloudBinding, id: string) {
    await this.locked(binding, async () => {
      if (!this.retryCurrent(binding, id)) return;
      try {
        const state = await this.refreshInstance(binding);
        if (!this.retryCurrent(binding, id)) return;
        if (
          ['running', 'booting'].includes(state.instance?.status ?? '') ||
          state.operation?.kind === 'boot'
        ) {
          this.update(
            binding,
            { bootRetry: { ...state.bootRetry!, status: 'accepted', nextAttemptAt: undefined } },
            '平台已接受开机，等待实例启动',
          );
          return;
        }
        assert(!state.operation, 'CLOUD_COMMAND_PENDING', '实例正在执行其他操作。');
        assert(
          state.instance?.status === 'shutdown',
          'CLOUD_NOT_STOPPED',
          '实例当前状态不支持开机。',
        );
        this.update(binding, {
          bootRetry: {
            ...state.bootRetry!,
            status: 'attempting',
            attempts: state.bootRetry!.attempts + 1,
            nextAttemptAt: undefined,
          },
        });
        await this.command(binding, 'boot');
        if (this.retryCurrent(binding, id))
          this.update(
            binding,
            { bootRetry: { ...this.state(binding).bootRetry!, status: 'accepted' } },
            '开机命令已接受，等待实例启动',
          );
      } catch (e) {
        if (!this.retryCurrent(binding, id)) return;
        const error =
          e instanceof StudioError
            ? e
            : new StudioError('CLOUD_BOOT_FAILED', '高级开机已停止，请检查实例状态。');
        const retry = this.state(binding).bootRetry!;
        if (error.code === 'CLOUD_NO_GPU') {
          this.update(binding, {
            bootRetry: {
              ...retry,
              status: 'waiting',
              nextAttemptAt: new Date(Date.now() + 3000).toISOString(),
            },
            error: error.message,
          });
          this.queueBootAttempt(binding, id, 3000);
        } else
          this.update(
            binding,
            {
              bootRetry: {
                ...retry,
                status: 'stopped',
                nextAttemptAt: undefined,
                endedAt: new Date().toISOString(),
              },
              error: error.message,
            },
            '高级开机已停止：' + error.message,
          );
      }
    });
  }
  dispose() {
    this.disposed = true;
    for (const timer of this.bootTimers.values()) clearTimeout(timer);
    this.bootTimers.clear();
    this.comfy.dispose();
  }
  async acknowledge(serviceId: string) {
    const binding = this.binding(serviceId);
    return this.locked(binding, async () => {
      const state = await this.refreshInstance(binding);
      assert(
        state.operation && Date.now() - Date.parse(state.operation.at) > 60000,
        'CLOUD_COMMAND_PENDING',
        '请等待至少一分钟并刷新状态后，再确认命令未执行。',
      );
      assert(
        ['running', 'shutdown'].includes(state.instance?.status ?? ''),
        'CLOUD_COMMAND_PENDING',
        '实例仍在状态切换中。',
      );
      return this.update(
        binding,
        { operation: undefined, error: undefined, shutdownRequested: false },
        '用户核对平台后清除了待确认命令',
      );
    });
  }
  async scheduleShutdown(serviceId: string, enabled: boolean) {
    const binding = this.binding(serviceId);
    if (enabled)
      assert(
        !isBootRetryActive(this.state(binding)),
        'CLOUD_BOOT_RETRY_ACTIVE',
        '请先取消高级开机。',
      );
    assert(
      !this.state(binding).operation || this.state(binding).operation?.kind === 'boot',
      'CLOUD_COMMAND_PENDING',
      '关机命令已发出，无法撤回，请刷新状态。',
    );
    return this.update(
      binding,
      {
        shutdownRequested: enabled,
        shutdownRequestId: enabled ? randomUUID() : undefined,
        error: undefined,
      },
      enabled ? '已安排任务完成后释放 GPU' : '已取消完成后关机',
    );
  }
  async setAutoShutdown(serviceId: string, enabled: boolean) {
    const service = this.db.require<ComfyService>('comfy_service', serviceId);
    const binding = this.binding(serviceId);
    this.db.put(
      'comfy_service',
      serviceId,
      { ...service, cloud: { ...binding, autoShutdown: enabled } },
      service.revision,
    );
    if (enabled && this.busy(binding))
      this.update(binding, { shutdownRequested: true, shutdownRequestId: randomUUID() });
    this.notify({ type: 'cloud.updated' });
    return { enabled };
  }
  private async stopIfIdle(binding: CloudBinding, release: boolean, automatic = false) {
    assert(
      !isBootRetryActive(this.state(binding)),
      'CLOUD_BOOT_RETRY_ACTIVE',
      '请先取消高级开机。',
    );
    const requestId = this.state(binding).shutdownRequestId;
    const stillRequested = () =>
      !automatic ||
      (this.state(binding).shutdownRequested &&
        this.state(binding).shutdownRequestId === requestId);
    if (automatic) {
      const ids = new Set(this.services(binding).map((s) => s.id));
      assert(
        !this.db
          .list<Job>('job')
          .some(
            (j) =>
              !!j.snapshot.serviceId && ids.has(j.snapshot.serviceId) && j.resultRecoveryNeeded,
          ),
        'CLOUD_RESULTS_PENDING',
        '有成品未完整保存，已暂停自动关机。请先在 ComfyUI 中核对结果，需要时可手动关机。',
      );
    }
    assert(
      !this.busy(binding),
      'CLOUD_BUSY',
      '此实例仍有未结束或状态待确认的任务，请使用任务完成后关机。',
    );
    assert(
      !this.comfy.isBusy(binding),
      'CLOUD_BUSY',
      automatic
        ? '实例正在执行模型下载或插件管理，暂不自动关机。'
        : '此实例正在执行模型下载或插件管理，请等待完成后再关机。',
    );
    const state = await this.refreshInstance(binding);
    assert(!state.operation, 'CLOUD_COMMAND_PENDING', '实例操作仍在处理中，请刷新状态。');
    if (state.instance?.status === 'shutdown') {
      assert(!this.busy(binding), 'CLOUD_BUSY');
      if (!stillRequested()) return;
      if (release && state.instance.gpuReleased !== true) await this.command(binding, 'release');
      else this.update(binding, { shutdownRequested: false, shutdownRequestId: undefined });
      return;
    }
    assert(
      state.instance?.status === 'running',
      'CLOUD_NOT_RUNNING',
      '实例尚未运行，暂不发送关机命令。',
    );
    for (const service of this.services(binding)) {
      const queue = await new ComfyClient({
        ...service,
        ...this.settings.resolveComfyForManagement(service.id),
      }).json('/queue');
      assert(
        Array.isArray(queue.queue_running) && Array.isArray(queue.queue_pending),
        'CLOUD_QUEUE_UNKNOWN',
        '无法确认远端队列，暂不关机。',
      );
      assert(
        !queue.queue_running.length && !queue.queue_pending.length,
        'CLOUD_REMOTE_BUSY',
        '远端仍有任务，暂不关机。',
      );
    }
    assert(!this.busy(binding), 'CLOUD_BUSY', '有新任务正在提交，暂不关机。');
    if (!stillRequested()) return;
    await this.command(binding, release ? 'release' : 'shutdown');
  }
  async shutdown(serviceId: string, release = true, cancelTasks = false) {
    const binding = this.binding(serviceId);
    assert(!this.state(binding).cancellingTasks, 'CLOUD_STOPPING', '正在取消任务并关机，请等待。');
    if (!cancelTasks)
      return this.locked(binding, async () => {
        await this.stopIfIdle(binding, release);
        return this.state(binding);
      });
    assert(this.pauseTasks, 'CLOUD_CANCEL_UNAVAILABLE');
    assert(
      !this.state(binding).operation,
      'CLOUD_COMMAND_PENDING',
      '实例操作尚未完成，请刷新后重试。',
    );
    assert(
      !isBootRetryActive(this.state(binding)),
      'CLOUD_BOOT_RETRY_ACTIVE',
      '请先取消高级开机。',
    );
    this.update(
      binding,
      { cancellingTasks: true, shutdownRequested: false, shutdownRequestId: undefined },
      '正在取消所有任务并关机',
    );
    let resume: (() => void) | undefined;
    try {
      resume = await this.pauseTasks(this.services(binding).map((s) => s.id));
      return await this.locked(binding, async () => {
        this.comfy.onInstanceStopped(binding, true);
        const state = await this.refreshInstance(binding);
        assert(!state.operation, 'CLOUD_COMMAND_PENDING');
        if (state.instance?.status === 'running')
          for (const service of this.services(binding))
            await new ComfyClient(this.settings.resolveComfyForManagement(service.id)).cancelAll();
        await this.stopIfIdle(binding, release);
        return this.state(binding);
      });
    } finally {
      resume?.();
      if (!this.disposed) this.update(binding, { cancellingTasks: false });
    }
  }
  /** 平台暂无 GPU、正在按间隔自动重试开机；任务此时排队等待，不计入启动超时。 */
  isWaitingForGpu(serviceId: string) {
    const service = this.settings.resolveComfy(serviceId);
    return !!service.cloud && isBootRetryActive(this.state(service.cloud));
  }
  /**
   * 开机遇到平台暂无 GPU 时，转入与高级开机相同的每 3 秒重试，任务保持等待开机。
   * 调用方已持有实例锁；重试由定时器在锁外执行。
   */
  private startBootRetryForJobs(binding: CloudBinding, serviceId: string, message: string) {
    const id = randomUUID();
    this.update(
      binding,
      {
        bootRetry: {
          id,
          serviceId,
          attempts: 1,
          status: 'waiting',
          nextAttemptAt: new Date(Date.now() + 3000).toISOString(),
        },
        error: message,
      },
      '暂无可用 GPU，任务排队等待，每 3 秒自动重试开机',
    );
    this.queueBootAttempt(binding, id, 3000);
  }
  /**
   * 任务提交前准备云实例：已关机就自动开机，返回任务应处的等待状态。
   * jobStartedAt 是任务开始占用资源的时间：用户取消或开机出错发生在它之后时，
   * 这个任务随之失败；更早结束的开机不影响新任务重新自动开机。
   */
  async prepare(
    serviceId: string,
    jobStartedAt?: string,
  ): Promise<'ready' | 'waiting_instance' | 'waiting_service'> {
    const service = this.settings.resolveComfy(serviceId);
    if (!service.cloud) return 'ready';
    const binding = service.cloud;
    assert(!this.state(binding).cancellingTasks, 'CLOUD_STOPPING', '正在取消任务并关机。');
    return this.locked(binding, async () => {
      assert(!this.state(binding).cancellingTasks, 'CLOUD_STOPPING');
      let state = await this.refreshInstance(binding);
      if (state.operation && state.operation.kind !== 'boot')
        throw new StudioError('CLOUD_STOPPING', '实例正在关机，请等待关机完成后重新生成。');
      if (state.instance?.status === 'shutdown') {
        if (isBootRetryActive(state)) return 'waiting_instance';
        const retry = state.bootRetry;
        const endedForThisJob =
          (retry?.status === 'cancelled' || retry?.status === 'stopped') &&
          !!retry.endedAt &&
          (!jobStartedAt || retry.endedAt >= jobStartedAt);
        if (endedForThisJob)
          throw new StudioError(
            'CLOUD_BOOT_CANCELLED',
            retry.status === 'cancelled'
              ? '开机已取消，任务不再等待 GPU，请重新开机后提交任务。'
              : `开机已停止：${state.error ?? '请检查实例状态'}`,
          );
        if (!state.operation) {
          try {
            await this.command(binding, 'boot');
          } catch (e) {
            if (e instanceof StudioError && e.code === 'CLOUD_NO_GPU') {
              this.startBootRetryForJobs(binding, serviceId, e.message);
              return 'waiting_instance';
            }
            if (!(e instanceof StudioError) || e.code !== 'CLOUD_COMMAND_UNCERTAIN') throw e;
          }
        }
        return 'waiting_instance';
      }
      if (['booting', 'deploying', 'shutting_down'].includes(state.instance?.status ?? ''))
        return 'waiting_instance';
      assert(
        state.instance?.status === 'running',
        'CLOUD_NOT_AVAILABLE',
        '实例当前不可运行，请在云 GPU 中查看状态。',
      );
      try {
        await new ComfyClient(service).ping();
        this.db.put('cloud_health', `cloud-health:${serviceId}`, {
          serviceId,
          ready: true,
          checkedAt: new Date().toISOString(),
          message: 'ComfyUI 已就绪',
        });
        return 'ready';
      } catch {
        this.db.put('cloud_health', `cloud-health:${serviceId}`, {
          serviceId,
          ready: false,
          checkedAt: new Date().toISOString(),
          message: 'ComfyUI 尚未就绪',
        });
        return 'waiting_service';
      }
    });
  }
  armAutoShutdown(serviceId: string) {
    const service = this.db.require<ComfyService>('comfy_service', serviceId);
    if (service.cloud?.autoShutdown && !this.state(service.cloud).shutdownRequested)
      this.update(service.cloud, { shutdownRequested: true, shutdownRequestId: randomUUID() });
  }
  async afterTick() {
    for (const saved of this.db.list<CloudRuntime>('cloud_runtime')) {
      const baseBinding: CloudBinding = {
        provider: 'xiangong',
        accountId: saved.accountId,
        instanceId: saved.instanceId,
        autoShutdown: false,
      };
      const binding = this.services(baseBinding)[0]?.cloud ?? baseBinding;
      const pendingRestart = this.comfy.hasPendingRestart(binding);
      if (
        saved.cancellingTasks ||
        (!saved.shutdownRequested && !saved.operation && !pendingRestart)
      )
        continue;
      await this.locked(binding, async () => {
        try {
          let state = this.state(binding);
          if (state.operation && Date.now() - Date.parse(state.checkedAt ?? '1970-01-01') > 5000)
            state = await this.refreshInstance(binding);
          if (
            state.shutdownRequested &&
            !state.operation &&
            !this.busy(binding) &&
            !this.comfy.isBusy(binding)
          ) {
            await this.stopIfIdle(binding, true, true);
          } else if (
            this.comfy.hasPendingRestart(binding) &&
            !state.operation &&
            state.instance?.status === 'running'
          ) {
            await this.comfy.tryPendingRestart(binding);
          }
        } catch (e) {
          this.update(binding, {
            error: e instanceof StudioError ? e.message : '无法确认实例状态，暂不关机。',
          });
        }
      });
    }
  }
  comfyState(serviceId: string) {
    return this.comfy.state(serviceId);
  }
  inspectComfy(serviceId: string) {
    return this.comfy.inspect(serviceId);
  }
  changeComfyLibrary(serviceId: string, input: XiangongLibraryChange) {
    return this.comfy.changeLibrary(serviceId, input);
  }
  cancelComfyPlugin(serviceId: string, id: string) {
    return this.comfy.cancelPlugin(serviceId, id);
  }
  restartComfy(serviceId: string) {
    return this.comfy.restartComfy(serviceId);
  }
  prepareGeneration(request: XiangongGenerationRequest) {
    return this.comfy.prepareGeneration(request);
  }
  prefetchModels(serviceId: string, jobId: string, dependencies: ModelDependency[]) {
    this.comfy.prefetchModels(serviceId, jobId, dependencies);
  }
  exitNotice() {
    const pending = this.db.list<CloudRuntime>('cloud_runtime').filter((s) => {
      const binding: CloudBinding = {
        provider: 'xiangong',
        accountId: s.accountId,
        instanceId: s.instanceId,
        autoShutdown: false,
      };
      return (
        s.cancellingTasks ||
        isBootRetryActive(s) ||
        s.shutdownRequested ||
        s.operation?.uncertain ||
        (s.operation && s.operation.kind !== 'boot') ||
        this.comfy.isBusy(binding) ||
        this.comfy.hasPendingRestart(binding)
      );
    });
    return { pending: pending.length };
  }
}
