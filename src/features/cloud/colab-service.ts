/** 管理 Studio 创建的一台运行时。开机请求先持久化，掉线后用同一请求编号向 Google 核对。 */
import {
  libraryChange,
  dependencyKey,
  modelCatalog,
  type ColabModel,
  type LibraryChange,
  type ColabLibrary,
  type ModelDownloadJob,
  type PluginJob,
} from '../../shared/colab-library';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StudioError, type ComfyService } from '../../shared/domain';
import { checkColabGrant, colabPermissionError } from '../../shared/colab-permissions';
import { isColabTunnelPort } from '../../shared/colab-tunnel';
import {
  colabSpecLabel,
  colabSpecSchema as specSchema,
  type ColabSpec,
} from '../../shared/colab-runtime';
import { colabScriptLabels, type ColabScriptAction } from '../../shared/colab-scripts';
import type { StudioDb } from '../../storage/database';
import type { SecretStore } from '../settings/service';
import { ColabDrive, driveOnlyToken, pickerCredentials, type DriveFile } from './colab-drive';
import { connectColabSsh, type ColabSsh } from './colab-ssh';
import {
  registeredModels,
  registerModel,
  pluginSources,
  changeSource,
} from '../comfy/source-catalog';
import { matchDependency, type ModelDependency } from '../workflows/model-dependencies';
import {
  listCloudSessions,
  recordCloudSessionEnd,
  recordCloudSessionStart,
} from './session-tracker';

const colabServiceId = '6bcb9eda-412a-420a-964b-b8b26157542d';
const allocationRetryMs = 3_000;
export type ColabPreparation =
  | { status: 'waiting_instance' | 'waiting_service'; detail: string; nextAttemptAt?: string }
  | { status: 'ready'; runtimeId: string };
type GenerationRequest = {
  jobId: string;
  target?: { accountId?: string; workspaceId?: string };
  dependencies: ModelDependency[];
  active: () => boolean;
};
type PreparationRun = {
  jobId: string;
  result: ColabPreparation;
  finished: boolean;
  error?: Error;
  active: () => boolean;
};
/** 视频任务代为开机的进度；分配失败后机器显示关机，但任务仍会在约定时间再次开机。 */
export type ColabGenerationBoot =
  { status: 'attempting' } | { status: 'waiting'; nextAttemptAt: string };
/** 手动持续重试开机的状态；用于无可用运行时每 3 秒自动重新申请，直到开机成功或用户取消。 */
export type ColabBootRetry = {
  id: string;
  attempts: number;
  status: 'attempting' | 'waiting' | 'accepted' | 'cancelled' | 'stopped';
  nextAttemptAt?: string;
  endedAt?: string;
  error?: string;
};
export function isColabBootRetryActive(retry: ColabBootRetry | undefined) {
  return retry?.status === 'attempting' || retry?.status === 'waiting';
}

const credentials = z.object({
  client_id: z.string(),
  client_secret: z.string(),
  refresh_token: z.string(),
  sub: z.string(),
  email: z.string(),
  driveGranted: z.boolean().optional(),
});
type Machine = {
  id: string;
  requestId: string;
  phase: 'starting' | 'running' | 'stopping';
  operation?: string;
  protectOutputs?: boolean;
  /** 手动点击开机或高级开机创建的实例，进入运行态后自动恢复快照并启动 ComfyUI。 */
  autoStartComfy?: boolean;
  tunnelPort?: number;
  pendingSnapshot?: {
    id: string;
    size: number;
    md5: string;
    action: Exclude<ColabScriptAction, 'start'>;
  };
};
type Config = {
  libraries?: Record<string, ColabLibrary>;
  workspace?: Awaited<ReturnType<ColabDrive['workspace']>>;
  spec?: ColabSpec;
  machine?: Machine;
  snapshot?: DriveFile;
};
type LibraryJob = PluginJob | ModelDownloadJob;
type LibraryResult = { applied: boolean; cancelled?: boolean };
const operationSchema = z.object({
  name: z.string().regex(/^operations\/[\w./-]+$/),
  done: z.boolean().optional(),
  error: z
    .object({
      message: z.string(),
      details: z
        .array(z.object({ '@type': z.string().optional(), reason: z.string().optional() }))
        .optional(),
    })
    .optional(),
});
class GoogleError extends StudioError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super('COLAB_HTTP_ERROR', message);
  }
}

function isAllocationCapacityError(message: string) {
  return (
    /\bCreateAssignment\b.*\bresource_exhausted\b/i.test(message) &&
    !/quota|credit|billing|rate.?limit/i.test(message)
  );
}

export class ColabService {
  private busy = false;
  private libraryJobs = new Map<string, LibraryJob>();
  private libraryQueue: {
    job: LibraryJob;
    finish: (value: LibraryResult) => void;
    fail: (error: unknown) => void;
  }[] = [];
  private activeLibraryJob?: LibraryJob;
  private draining = false;
  private startingWorkflow = false;
  private stoppingMachine = false;
  private priorityPreparation?: () => Promise<void>;
  private preparation?: PreparationRun;
  private bootRetry?: ColabBootRetry;
  private bootTimer?: ReturnType<typeof setTimeout>;
  private pendingAutoStartComfyId?: string;
  private deferredUploads: (() => Promise<void>)[] = [];
  private pendingStartupModels?: { runtimeId: string; workspaceId: string; models: ColabModel[] };
  private activeStartupPrefetch?: { runtimeId: string; key: string };
  /** 记录当前运行时已就绪的模型键；同一运行时后续任务不再重复检测与下载。 */
  private readyModelsRuntimeId?: string;
  private readyModelKeys = new Set<string>();
  private disposed = false;
  private token?: { value: string; expires: number };
  private driveToken?: { value: string; expires: number; refreshToken: string };
  private readonly drive = new ColabDrive((forceRefresh) => this.accessToken(forceRefresh));
  private ssh?: ColabSsh;
  private sshMachineId?: string;
  private localUrl?: string;
  private logs: Record<ColabScriptAction, string[]> = {
    build: [],
    capture: [],
    upgrade: [],
    start: [],
  };
  private currentTask?: string;
  constructor(
    private db: StudioDb,
    private secrets: SecretStore,
  ) {
    registeredModels(db);
    pluginSources(db);
    this.syncExecutionService();
  }
  endpoint() {
    return this.ssh?.alive && this.sshMachineId === this.config().machine?.id
      ? this.localUrl
      : undefined;
  }
  async reconnectJob(runtimeId: string | undefined) {
    const machine = this.config().machine;
    if (!machine || machine.id !== runtimeId)
      throw new StudioError(
        'COLAB_RUNTIME_CHANGED',
        '原任务的 Colab 运行时已释放，请核对原任务记录。',
      );
    if (this.endpoint()) return true;
    if (this.busy) return false;
    await this.workflow('tunnel');
    return true;
  }
  private syncExecutionService(reselect = false) {
    const existing = this.db.get<ComfyService>('comfy_service', colabServiceId)?.data;
    const workspace = this.config().workspace;
    const account = workspace && this.account();
    if ((!account && !existing) || (existing?.deletedAt && !reselect)) return;
    const colab =
      account && workspace
        ? { accountId: account.sub, workspaceId: workspace.id }
        : existing?.colab;
    const enabled = !!(workspace && account);
    if (
      !existing?.deletedAt &&
      existing?.enabled === enabled &&
      existing.colab?.accountId === colab?.accountId &&
      existing.colab?.workspaceId === colab?.workspaceId
    )
      return;
    this.db.put('comfy_service', colabServiceId, {
      name: 'Google Colab',
      colab,
      enabled,
      baseUrl: '',
      headers: [],
    });
  }
  private config(): Config {
    return this.db.get<Config>('preference', 'colab-machine')?.data ?? {};
  }
  private appendStartLog(message: string) {
    this.logs.start.push(
      new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + message,
    );
    if (this.logs.start.length > 300) this.logs.start.shift();
  }
  private resetReadyModels(runtimeId?: string) {
    if (this.readyModelsRuntimeId === runtimeId) return;
    this.readyModelsRuntimeId = runtimeId;
    this.readyModelKeys.clear();
  }
  private markModelsReady(runtimeId: string, models: Pick<ColabModel, 'category' | 'name'>[]) {
    this.resetReadyModels(runtimeId);
    for (const model of models) {
      this.readyModelKeys.add(dependencyKey(model));
    }
  }
  private isModelReady(
    runtimeId: string | undefined,
    model: Pick<ColabModel, 'category' | 'name'>,
  ) {
    return (
      !!runtimeId &&
      this.readyModelsRuntimeId === runtimeId &&
      this.readyModelKeys.has(dependencyKey(model))
    );
  }
  private save(config: Config) {
    this.db.put('preference', 'colab-machine', config);
    if (!config.machine) {
      this.resetReadyModels(undefined);
      for (const [key, job] of this.libraryJobs) {
        if (job.kind === 'downloadModel') this.libraryJobs.delete(key);
      }
    } else if (this.readyModelsRuntimeId && this.readyModelsRuntimeId !== config.machine.id) {
      this.resetReadyModels(config.machine.id);
    }
  }
  private configuredTunnelPort() {
    return (
      this.db.get<{ port: number | null }>('preference', 'colab-tunnel-port')?.data.port ?? null
    );
  }
  private configuredHourlyCredits(): number | undefined {
    const value = this.db.get<{ hourlyCredits: number | null }>('preference', 'colab-pricing')?.data
      .hourlyCredits;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  setHourlyCredits(hourlyCredits: number | null) {
    if (
      hourlyCredits !== null &&
      (typeof hourlyCredits !== 'number' || !Number.isFinite(hourlyCredits) || hourlyCredits < 0)
    ) {
      throw new StudioError('INVALID_INPUT', '每小时积分单价不能为负数。');
    }
    this.db.put('preference', 'colab-pricing', { hourlyCredits });
    const machine = this.config().machine;
    if (machine && machine.phase === 'running') {
      recordCloudSessionStart(this.db, {
        provider: 'colab',
        targetKey: 'colab',
        instanceId: machine.id,
        label: this.config().spec ? colabSpecLabel(this.config().spec!) : undefined,
        unitPricePerHour: hourlyCredits ?? undefined,
        priceUnit: 'credits',
      });
    }
    return this.state();
  }
  private account() {
    const value = this.secrets.get('colab-account');
    return value ? credentials.parse(JSON.parse(value)) : undefined;
  }
  state() {
    const config = this.config();
    const jobs = [...this.libraryJobs.values()];
    const active = this.activeLibraryJob;
    return {
      email: this.account()?.email,
      spec: config.spec,
      runtimeId: config.machine?.id,
      driveGranted: this.account()?.driveGranted === true,
      workspace: config.workspace && { id: config.workspace.id, name: config.workspace.name },
      snapshot: config.workspace ? config.snapshot : undefined,
      logs: this.logs,
      library: this.library(config),
      pluginJobs: jobs.filter((job) => job.kind === 'plugin'),
      modelJobs: jobs.filter((job) => job.kind === 'downloadModel'),
      queuedJobIds: this.libraryQueue.map(({ job }) => job.id),
      preparingGeneration: !!this.preparation && !this.preparation.finished,
      task: this.currentTask,
      uploadingModel: this.currentTask === '回存模型到 Drive',
      downloadingModel:
        active?.kind === 'downloadModel' ? active.category + '/' + active.name : undefined,
      progress: this.currentTask ? this.ssh?.progress : undefined,
      tunnelPort: this.configuredTunnelPort(),
      hourlyCredits: this.configuredHourlyCredits(),
      sessions: listCloudSessions(this.db, { provider: 'colab', limit: 30 }),
      localUrl: this.endpoint(),
      phase: config.machine?.phase ?? ('off' as const),
      generationBoot: this.generationBoot(config),
      bootRetry: this.bootRetry,
    };
  }
  /** 只在任务仍有效且机器尚未运行时返回，避免已取消任务继续占用界面上的开机状态。 */
  private generationBoot(config: Config): ColabGenerationBoot | undefined {
    const run = this.preparation;
    if (!run || run.error || config.machine?.phase === 'running' || !run.active()) return undefined;
    if (run.result.status === 'waiting_instance' && run.result.nextAttemptAt)
      return { status: 'waiting', nextAttemptAt: run.result.nextAttemptAt };
    return run.finished ? undefined : { status: 'attempting' };
  }
  connect(input: unknown) {
    const account = credentials.parse(input);
    if (
      this.busy ||
      isColabBootRetryActive(this.bootRetry) ||
      (this.config().machine && this.account()?.sub !== account.sub)
    )
      throw new StudioError('COLAB_OPERATION_FAILED', '请使用创建当前机器的 Google 账号。');
    if (this.account()?.sub !== account.sub) {
      this.secrets.set('colab-drive-picker', '');
      this.logs = { build: [], capture: [], upgrade: [], start: [] };
      this.libraryJobs.clear();
      this.save({});
    }
    this.secrets.set('colab-account', JSON.stringify(account));
    this.syncExecutionService();
    this.token = undefined;
    this.driveToken = undefined;
    return this.state();
  }
  /** 连接 Google 账号并在已授权 Drive 且尚未绑定目录时，自动查找或创建默认工作目录。 */
  async connectAndPrepareWorkspace(input: unknown) {
    const state = this.connect(input);
    if (!this.account()?.driveGranted || this.config().workspace || this.busy) return state;
    this.busy = true;
    try {
      const workspace = await this.drive.defaultWorkspace();
      const inventory = await this.drive.inventory(workspace);
      this.save({ ...this.config(), workspace, ...inventory });
      this.syncExecutionService(true);
    } catch {
      // 自动创建默认目录失败（例如项目尚未启用 Drive API）不影响账号登录本身，仍可手动选择目录。
    } finally {
      this.busy = false;
    }
    return this.state();
  }
  async pick(input: unknown) {
    if (this.busy) throw new StudioError('COLAB_BUSY', '请等待当前操作完成。');
    this.busy = true;
    try {
      const selection = pickerCredentials.parse(input);
      const account = this.account();
      if (!account?.driveGranted || account.email.toLowerCase() !== selection.email.toLowerCase())
        throw new StudioError(
          'DRIVE_ACCOUNT',
          '请先重新授权 Drive，并使用 Colab 所连接的 Google 账号选择目录。',
        );
      const config = this.config();
      const [id] = selection.fileIds;
      if (
        config.workspace &&
        config.workspace.id !== id &&
        (config.machine?.protectOutputs || config.machine?.pendingSnapshot)
      )
        throw new StudioError('COLAB_BUSY', '请先释放当前机器，再更换 Drive 工作目录。');
      const workspace = await this.drive.workspace(id);
      const inventory = await this.drive.inventory(workspace);
      if (!config.workspace && config.machine) {
        // 旧版的上传回执指向旧目录；迁移时为尚待上传的快照重新分配目标。
        if (config.machine.pendingSnapshot)
          config.machine.pendingSnapshot.id = await this.drive.generateId();
      }
      if (config.workspace?.id !== id) this.libraryJobs.clear();
      this.secrets.set('colab-drive-picker', JSON.stringify(selection));
      this.driveToken = undefined;
      this.save({ ...config, workspace, ...inventory });
      this.syncExecutionService(true);
      return this.state();
    } finally {
      this.busy = false;
    }
  }
  private library(config: Config): ColabLibrary {
    const selected = config.workspace && config.libraries?.[config.workspace.id];
    if (!selected) return { plugins: [], models: [] };
    const catalog = new Map(
      this.downloadCatalog(config).map(({ model }) => [dependencyKey(model), model]),
    );
    return {
      plugins: selected.plugins,
      models: selected.models.flatMap((item) => catalog.get(dependencyKey(item)) ?? []),
    };
  }
  private downloadCatalog(config: Config) {
    // 下载地址统一从应用列表解析，工作目录只决定开机清单和是否回存 Drive。
    const library = config.workspace && config.libraries?.[config.workspace.id];
    const selected = new Map(library?.models.map((model) => [dependencyKey(model), model.cache]));
    return modelCatalog(registeredModels(this.db)).map(({ model }) => ({
      model: { ...model, cache: selected.get(dependencyKey(model)) ?? false },
    }));
  }
  private async preparePlugins(library: ColabLibrary, ssh: ColabSsh) {
    const sources = new Set(pluginSources(this.db).map((repo) => repo.toLowerCase()));
    for (const plugin of library.plugins) {
      if (!plugin.installed || sources.has(plugin.repo.toLowerCase()))
        await ssh.run('plugin', plugin);
    }
  }
  resumeStartupDownloads() {
    const pending = this.pendingStartupModels;
    if (
      !pending ||
      (this.busy && !this.draining) ||
      this.activeStartupPrefetch?.runtimeId === pending.runtimeId
    )
      return;
    this.pendingStartupModels = undefined;
    const config = this.config();
    if (config.machine?.id !== pending.runtimeId || config.workspace?.id !== pending.workspaceId)
      return;
    const saved = this.library(config).models;
    for (const item of pending.models) {
      const key = dependencyKey(item);
      if (
        this.isModelReady(config.machine.id, item) ||
        this.libraryJobs.has(key) ||
        !saved.some((current) => dependencyKey(current) === key)
      )
        continue;
      void this.changeLibrary({
        kind: 'downloadModel',
        name: item.name,
        category: item.category,
      }).catch(() => {
        // 下载失败会保留在模型列表，用户可针对该项重试。
      });
    }
  }
  async changeLibrary(input: LibraryChange): Promise<LibraryResult> {
    const parsed = libraryChange.safeParse(input);
    if (!parsed.success)
      throw new StudioError(
        'COLAB_LIBRARY',
        '请检查 GitHub 仓库地址、模型文件名和 HTTPS 下载地址。',
      );
    const change = parsed.data;
    if (
      change.kind === 'registerModel' ||
      change.kind === 'removeModelSource' ||
      change.kind === 'savePluginSource' ||
      change.kind === 'removePluginSource'
    ) {
      changeSource(this.db, change);
      return { applied: false };
    }
    if (change.kind === 'cancelModelDownload')
      return this.cancelQueuedJob(change.id, 'downloadModel');
    if (this.busy && !this.draining) throw new StudioError('COLAB_BUSY', '请等待当前操作完成。');
    const config = this.config();
    if (!config.workspace) throw new StudioError('DRIVE_FOLDER', '请先选择工作目录。');
    if (change.kind === 'model' || change.kind === 'selectModel' || change.kind === 'removeModel') {
      if (this.busy) throw new StudioError('COLAB_BUSY', '请等待当前操作完成。');
      if (change.kind === 'selectModel') {
        const source = matchDependency(change, this.downloadCatalog(config)).entry?.model;
        if (!source) throw new StudioError('COLAB_LIBRARY', '模型源已移除，请刷新后重试。');
        return this.applyLibraryChange({
          kind: 'model',
          model: { ...source, cache: change.cache },
        });
      }
      return this.applyLibraryChange(change);
    }
    if (change.kind === 'downloadModel' && config.machine?.phase !== 'running')
      throw new StudioError('COLAB_OFF', '请先启动 Colab 运行时。');
    if (
      change.kind === 'plugin' &&
      change.installed &&
      !pluginSources(this.db).some((repo) => repo.toLowerCase() === change.repo.toLowerCase())
    )
      changeSource(this.db, { kind: 'savePluginSource', repo: change.repo });
    const key =
      change.kind === 'plugin' ? change.repo.toLowerCase() : change.category + '/' + change.name;
    const previous = this.libraryJobs.get(key);
    if (previous?.status === 'queued' || previous?.status === 'running')
      throw new StudioError(
        'COLAB_BUSY',
        change.kind === 'plugin' ? '该插件已在队列中。' : '该模型已在下载队列中。',
      );
    const job: LibraryJob =
      change.kind === 'plugin'
        ? { ...change, id: randomUUID(), status: 'queued', lines: [] }
        : { ...change, id: randomUUID(), status: 'queued' };
    this.libraryJobs.delete(key);
    this.libraryJobs.set(key, job);
    return new Promise((finish, fail) => {
      this.libraryQueue.push({ job, finish, fail });
      if (!this.draining) void this.drainLibraryQueue();
    });
  }
  cancelPlugin(id: string) {
    this.cancelQueuedJob(id, 'plugin');
    return this.state();
  }
  private cancelQueuedJob(id: string, kind: LibraryJob['kind']) {
    const index = this.libraryQueue.findIndex(({ job }) => job.id === id && job.kind === kind);
    if (index < 0) throw new StudioError('COLAB_BUSY', '该任务已开始或结束。');
    const [entry] = this.libraryQueue.splice(index, 1);
    entry.job.status = 'cancelled';
    const result = { applied: false, cancelled: true };
    entry.finish(result);
    return result;
  }
  private async drainLibraryQueue() {
    // 插件和模型共用同一条 SSH 连接。整批任务持有操作锁，避免队列换项时被关机或切换目录打断。
    this.busy = true;
    this.draining = true;
    try {
      while (this.priorityPreparation || this.libraryQueue.length || this.deferredUploads.length) {
        this.activeLibraryJob = undefined;
        if (this.priorityPreparation) {
          const prepare = this.priorityPreparation;
          this.priorityPreparation = undefined;
          await prepare();
          continue;
        }
        if (!this.libraryQueue.length) {
          // 回存大模型可能持续很久，设置任务名让卡片显示回存进度并写入执行日志。
          this.currentTask = '回存模型到 Drive';
          if (this.ssh) {
            this.ssh.progress = undefined;
            this.ssh.onProgress = (line) => this.appendStartLog(line);
          }
          await this.deferredUploads.shift()!()
            .catch((error) => {
              this.appendStartLog(
                '回存 Drive 失败 · ' + (error instanceof Error ? error.message : '请重试模型下载'),
              );
            })
            .finally(() => {
              if (this.ssh) this.ssh.onProgress = undefined;
              this.currentTask = undefined;
            });
          continue;
        }
        const entry = this.libraryQueue.shift()!;
        const job = entry.job;
        this.activeLibraryJob = job;
        job.status = 'running';
        try {
          const result =
            job.kind === 'plugin' ? await this.runPluginJob(job) : await this.downloadModel(job);
          job.status = 'done';
          entry.finish(result);
        } catch (error) {
          job.status = 'failed';
          if (job.kind === 'downloadModel')
            job.error = error instanceof Error ? error.message : '模型下载失败。';
          entry.fail(error);
        }
      }
    } finally {
      this.activeLibraryJob = undefined;
      this.draining = false;
      if (!this.stoppingMachine) this.busy = false;
    }
  }
  private async runPluginJob(job: PluginJob) {
    const record = (line: string) => {
      job.lines.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + line);
      if (job.lines.length > 300) job.lines.shift();
    };
    try {
      record(job.installed ? '开始安装插件' : '开始删除插件');
      const result = await this.applyLibraryChange(
        { kind: 'plugin', repo: job.repo, installed: job.installed },
        record,
      );
      record(result.applied ? '执行完成' : '清单已保存，下次启动 ComfyUI 时应用');
      return result;
    } catch (error) {
      record(error instanceof StudioError ? error.message : '插件操作失败。');
      throw error;
    }
  }
  private async applyLibraryChange(
    change: Extract<LibraryChange, { kind: 'plugin' | 'model' | 'removeModel' }>,
    record?: (line: string) => void,
  ) {
    const config = this.config();
    if (!config.workspace) throw new StudioError('DRIVE_FOLDER', '请先选择工作目录。');
    const library = this.library(config);
    try {
      let applied = false;
      if (change.kind === 'plugin') {
        const name = change.repo.split('/').pop()!.toLowerCase();
        if (
          library.plugins.some(
            (item) =>
              item.installed &&
              item.repo.toLowerCase() !== change.repo.toLowerCase() &&
              item.repo.split('/').pop()!.toLowerCase() === name,
          )
        )
          throw new StudioError('COLAB_PLUGIN', '已有插件使用相同目录名。');
        if (config.machine?.phase === 'running') {
          const ssh = await this.connection(config.machine);
          ssh.onProgress = record;
          if ((await ssh.run('environment')).ready) {
            await ssh.run('plugin', change);
            applied = true;
          }
        }
        library.plugins = library.plugins.filter(
          (item) => item.repo.toLowerCase() !== change.repo.toLowerCase(),
        );
        library.plugins.push({ repo: change.repo, installed: change.installed });
      } else {
        const item = change.kind === 'model' ? change.model : change;
        library.models = library.models.filter(
          (model) => model.category !== item.category || model.name !== item.name,
        );
        if (change.kind === 'model') library.models.push(change.model);
      }
      const workspaceId = config.workspace.id;
      this.db.transaction(() => {
        if (change.kind === 'model') registerModel(this.db, change.model);
        this.save({ ...config, libraries: { ...config.libraries, [workspaceId]: library } });
      });
      return { applied };
    } finally {
      if (record && this.ssh) this.ssh.onProgress = undefined;
    }
  }
  /** 调度器轮询状态；大文件传输留在后台，同一运行时只接管一个任务的准备过程。 */
  prepareGeneration(request: GenerationRequest): ColabPreparation {
    const config = this.config();
    if (!config.workspace || !this.account()?.driveGranted)
      throw new StudioError('COLAB_CONFIG', '请在 Colab 设置中授权并选择 Drive 工作目录。');
    if (
      request.target?.workspaceId &&
      (request.target.workspaceId !== config.workspace.id ||
        request.target.accountId !== this.account()?.sub)
    )
      throw new StudioError('COLAB_CONFIG', '请切回任务提交时使用的 Colab 账号和工作目录。');
    const previous = this.preparation;
    if (previous?.jobId === request.jobId) {
      if (previous.error) throw previous.error;
      if (
        !previous.finished ||
        (previous.result.status === 'waiting_instance' &&
          previous.result.nextAttemptAt &&
          Date.parse(previous.result.nextAttemptAt) > Date.now()) ||
        (previous.result.status === 'ready' &&
          previous.result.runtimeId === config.machine?.id &&
          this.endpoint())
      )
        return previous.result;
    }
    const waiting = { status: 'waiting_service', detail: '等待当前 Colab 操作完成' } as const;
    const canRunImmediately =
      config.machine?.phase === 'running' &&
      !!config.machine.id &&
      (!!this.endpoint() || (this.startingWorkflow && !!this.ssh?.alive));
    if ((previous && !previous.finished) || (this.busy && !this.draining && !canRunImmediately))
      return waiting;
    const catalog = this.downloadCatalog(config);
    const models = new Map<string, ColabModel>();
    const missing: string[] = [];
    for (const dependency of request.dependencies) {
      const match = matchDependency(dependency, catalog);
      if (match.entry) models.set(dependencyKey(match.entry.model), match.entry.model);
      else if (match.ambiguous)
        throw new StudioError(
          'COLAB_MODEL_CATEGORY',
          '模型列表中有多个 ' + dependency.name + '，请在工作流指定分类后重新提交。',
        );
      else missing.push((dependency.category ? dependency.category + '/' : '') + dependency.name);
    }
    if (missing.length)
      return {
        status: 'waiting_service',
        detail:
          '待补录模型 · ' +
          missing.join('、') +
          '（在工作流或 ComfyUI 的模型源中补录地址后自动继续）',
      };
    const runtimeId = config.machine?.id;
    const unreadyModels = [...models.values()].filter(
      (model) => !this.isModelReady(runtimeId, model),
    );
    // 当前运行时已具备该工作流所需的全部模型且隧道可用，直接放行，无需再检测和下载。
    if (
      config.machine?.phase === 'running' &&
      runtimeId &&
      this.endpoint() &&
      unreadyModels.length === 0
    ) {
      return { status: 'ready', runtimeId };
    }
    const run: PreparationRun = {
      jobId: request.jobId,
      result: waiting,
      finished: false,
      active: request.active,
    };
    this.preparation = run;
    const executePreparation = async () => {
      try {
        if (request.active() && !this.disposed)
          await this.startForGeneration(
            unreadyModels,
            run,
            () => !this.disposed && request.active(),
            canRunImmediately,
          );
      } catch (error) {
        if (error instanceof StudioError && error.code === 'COLAB_CAPACITY') {
          // 分配明确失败后释放操作锁，由原任务在下次到期时再开机；等待期间仍可取消任务或更换机型。
          const nextAttempt = new Date(Date.now() + allocationRetryMs);
          const time = nextAttempt.toLocaleTimeString('zh-CN', { hour12: false });
          run.result = {
            status: 'waiting_instance',
            detail:
              (config.spec ? colabSpecLabel(config.spec) : 'Colab') +
              ' 本次分配失败，' +
              time +
              ' 自动重试',
            nextAttemptAt: nextAttempt.toISOString(),
          };
        } else if (
          error instanceof StudioError &&
          error.code === 'COLAB_WORKER' &&
          error.message.includes('远端任务仍在执行')
        )
          run.result = { status: 'waiting_service', detail: '正在等待运行时完成已有操作' };
        else
          run.error =
            error instanceof StudioError
              ? error
              : new StudioError(
                  'COLAB_PREPARATION',
                  error instanceof Error ? error.message : 'Colab 任务准备失败。',
                );
      } finally {
        run.finished = true;
        if (!canRunImmediately) {
          this.currentTask = undefined;
          if (this.ssh) this.ssh.onProgress = undefined;
        }
      }
    };
    if (canRunImmediately) {
      // ComfyUI 已运行且隧道可用时，立刻并发拉取该工作流缺失的模型，不必等待后台开机清单里正在下载的单个模型结束。
      void executePreparation();
    } else {
      this.priorityPreparation = executePreparation;
      if (!this.draining) void this.drainLibraryQueue();
    }
    return run.result;
  }
  private async startForGeneration(
    models: ColabModel[],
    run: PreparationRun,
    active: () => boolean,
    concurrent = false,
  ) {
    let config = this.config();
    if (!config.spec) throw new StudioError('COLAB_SPEC', '请先在 Colab 设置中选择机型。');
    if (config.machine?.phase === 'stopping' || config.machine?.pendingSnapshot)
      throw new StudioError('COLAB_BUSY', '请先完成当前运行时释放或快照操作。');
    // 视频任务接管自动开机时停止手动重试计时器，避免两套开机轮询互相抢锁。
    if (isColabBootRetryActive(this.bootRetry)) this.cancelBootRetry();
    const report = (message: string) => {
      run.result = { status: 'waiting_service', detail: message };
      this.appendStartLog(message);
    };
    if (!concurrent) this.currentTask = '准备生成环境';
    if (config.machine?.phase === 'running' && !this.endpoint()) {
      await this.updateMachine('refresh', false);
      config = this.config();
    }
    if (!config.machine) {
      const inventory = await this.drive.inventory(config.workspace!);
      if (!inventory.snapshot)
        throw new StudioError('DRIVE_FILE', '请先在 Colab 设置中构建环境快照。');
      this.save({ ...config, ...inventory });
    }
    const deadline = Date.now() + 15 * 60 * 1000;
    while (this.config().machine?.phase !== 'running') {
      if (!active()) return;
      run.result = { status: 'waiting_instance', detail: '正在启动 Google Colab' };
      if (Date.now() >= deadline)
        throw new StudioError('COLAB_TIMEOUT', '等待 Colab 开机超时，请检查运行时状态。');
      const phase = this.config().machine?.phase;
      await this.updateMachine(phase ? 'refresh' : 'start', false, false);
      if (this.config().machine?.phase !== 'running')
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (!active()) return;
    config = this.config();
    const machine = config.machine!;
    if (this.pendingAutoStartComfyId === machine.id) this.pendingAutoStartComfyId = undefined;
    const ssh = await this.connection(machine);
    if (!concurrent) {
      ssh.progress = undefined;
      ssh.onProgress = report;
    }
    const warm = concurrent ? true : !!(await ssh.run('runtimeReady')).ready;
    const driveToken = await this.driveAccessToken(report);
    let snapshot: DriveFile | undefined;
    if (!warm) {
      snapshot = (await this.drive.inventory(config.workspace!)).snapshot;
      if (!snapshot) throw new StudioError('DRIVE_FILE', '工作目录中没有可用环境快照。');
      if (!driveToken && !(await ssh.run('environment')).ready)
        await ssh.stageSnapshot(await this.drive.download(snapshot.id));
    }
    if (!active()) return;
    this.save({
      ...config,
      snapshot: snapshot ?? config.snapshot,
      machine: { ...machine, protectOutputs: true, autoStartComfy: undefined },
    });
    const pendingModels = models.filter((model) => !this.isModelReady(machine.id, model));
    if (pendingModels.length || snapshot) {
      report(pendingModels.length ? '准备模型 0/' + pendingModels.length : '准备 ComfyUI 环境');
      await this.prepareRequiredModels(
        machine.id,
        config.workspace!.id,
        pendingModels,
        ssh,
        driveToken,
        report,
        snapshot,
        concurrent ? report : undefined,
      );
    }
    if (!active()) return;
    if (concurrent && !this.endpoint()) {
      report('任务模型已就绪，等待 ComfyUI 启动完成');
      const waitDeadline = Date.now() + 15 * 60 * 1000;
      while (this.startingWorkflow && !this.endpoint() && Date.now() < waitDeadline) {
        if (!active()) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!active()) return;
    }
    if (!warm) {
      await this.preparePlugins(this.library(config), ssh);
      await ssh.run('start', { device: config.spec!.variant === 'VARIANT_CPU' ? 'cpu' : 'cuda' });
      this.pendingStartupModels = {
        runtimeId: machine.id,
        workspaceId: config.workspace!.id,
        models: this.library(config).models,
      };
    }
    if (!this.endpoint()) {
      const latestMachine = this.config().machine;
      if (!latestMachine || latestMachine.phase !== 'running')
        throw new StudioError('COLAB_OFF', 'Colab 运行时已停止，请重试。');
      await this.openTunnel(latestMachine, ssh);
    }
    run.result = { status: 'ready', runtimeId: machine.id };
  }
  private async prepareRequiredModels(
    runtimeId: string,
    workspaceId: string,
    models: ColabModel[],
    ssh: ColabSsh,
    token: string | undefined,
    record: (line: string) => void,
    snapshot?: DriveFile,
    onProgress?: (line: string) => void,
  ) {
    // 接管同名的手动排队请求。该下载原来的按钮和调用者都收到这一次传输的结果。
    const keys = new Set(models.map(dependencyKey));
    const claimed = this.libraryQueue.filter(
      ({ job }) => job.kind === 'downloadModel' && keys.has(dependencyKey(job)),
    );
    this.libraryQueue = this.libraryQueue.filter((entry) => !claimed.includes(entry));
    const jobs = models.map((model) => {
      const existing = claimed.find(
        ({ job }) => job.kind === 'downloadModel' && dependencyKey(job) === dependencyKey(model),
      )?.job;
      const job: ModelDownloadJob =
        existing?.kind === 'downloadModel'
          ? existing
          : {
              kind: 'downloadModel',
              name: model.name,
              category: model.category,
              id: randomUUID(),
              status: 'running',
            };
      job.status = 'running';
      this.libraryJobs.set(dependencyKey(model), job);
      return job;
    });
    try {
      await this.prepareModels(workspaceId, models, ssh, token, record, { snapshot }, onProgress);
      if (models.length) this.markModelsReady(runtimeId, models);
      for (const job of jobs) job.status = 'done';
      for (const entry of claimed) entry.finish({ applied: true });
    } catch (error) {
      for (const job of jobs) {
        job.status = 'failed';
        job.error = error instanceof Error ? error.message : '任务模型准备失败。';
      }
      for (const entry of claimed) entry.fail(error);
      throw error;
    }
  }
  private async downloadModel(selection: Pick<ColabModel, 'category' | 'name'>) {
    const config = this.config();
    if (config.machine?.phase !== 'running')
      throw new StudioError('COLAB_OFF', '请先启动 Colab 运行时。');
    if (!config.workspace) throw new StudioError('DRIVE_FOLDER', '请先选择 Drive 工作目录。');
    const model = matchDependency(selection, this.downloadCatalog(config)).entry?.model;
    if (!model) throw new StudioError('COLAB_LIBRARY', '模型已移出列表，请刷新后重试。');
    this.currentTask = '下载模型';
    if (this.ssh) this.ssh.progress = undefined;
    let activeSsh: ColabSsh | undefined;
    try {
      const ssh = await this.connection(config.machine);
      activeSsh = ssh;
      const record = (line: string) => {
        ssh.progress = line;
        this.appendStartLog(line);
      };
      ssh.onProgress = (line) => this.appendStartLog(line);
      this.appendStartLog(`开始下载模型 · ${model.category}/${model.name}`);
      const driveToken = await this.driveAccessToken(record);
      await this.prepareModels(config.workspace.id, [model], ssh, driveToken, record);
      this.markModelsReady(config.machine.id, [model]);
      this.appendStartLog(`模型已就绪 · ${model.name}`);
      return { applied: true };
    } catch (error) {
      this.appendStartLog(
        `模型下载失败 · ${model.name} · ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    } finally {
      if (activeSsh) activeSsh.onProgress = undefined;
      this.currentTask = undefined;
    }
  }
  private startParallelStartupModel(
    runtimeId: string,
    workspaceId: string,
    model: ColabModel,
    ssh: ColabSsh,
    driveToken: string | undefined,
  ) {
    const key = dependencyKey(model);
    const job: ModelDownloadJob = {
      kind: 'downloadModel',
      name: model.name,
      category: model.category,
      id: randomUUID(),
      status: 'running',
    };
    this.libraryJobs.set(key, job);
    this.activeStartupPrefetch = { runtimeId, key };
    const logLine = (line: string) => this.appendStartLog(line);
    this.appendStartLog(`开始下载模型 · ${model.category}/${model.name}`);
    void this.prepareModels(workspaceId, [model], ssh, driveToken, logLine, undefined, logLine)
      .then(() => {
        job.status = 'done';
        this.markModelsReady(runtimeId, [model]);
        this.appendStartLog(`模型已就绪 · ${model.name}`);
      })
      .catch((error) => {
        job.status = 'failed';
        job.error = error instanceof Error ? error.message : '模型下载失败。';
        this.appendStartLog(`模型下载失败 · ${model.name} · ${job.error}`);
      })
      .finally(() => {
        if (
          this.activeStartupPrefetch?.runtimeId === runtimeId &&
          this.activeStartupPrefetch.key === key
        ) {
          this.activeStartupPrefetch = undefined;
        }
        // ComfyUI 仍在解压或启动期间，若没有高优先级生成任务正在准备，当前模型下完立刻续下下一个，避免网络空等。
        const hasActiveTaskPreparation = !!this.preparation && !this.preparation.finished;
        if (
          !this.disposed &&
          !hasActiveTaskPreparation &&
          this.busy &&
          !this.draining &&
          this.pendingStartupModels?.runtimeId === runtimeId
        ) {
          const currentConfig = this.config();
          if (
            currentConfig.machine?.id === runtimeId &&
            currentConfig.machine.phase === 'running' &&
            currentConfig.workspace?.id === workspaceId
          ) {
            const nextModel = this.pendingStartupModels.models.find(
              (item) =>
                !this.isModelReady(runtimeId, item) && !this.libraryJobs.has(dependencyKey(item)),
            );
            if (nextModel) {
              this.startParallelStartupModel(runtimeId, workspaceId, nextModel, ssh, driveToken);
              return;
            }
          }
        }
        this.resumeStartupDownloads();
      });
  }
  private async prepareModels(
    workspaceId: string,
    models: ColabModel[],
    ssh: ColabSsh,
    driveToken: string | undefined,
    record: (line: string) => void,
    task?: { snapshot?: DriveFile },
    onProgress?: (line: string) => void,
  ) {
    if (!models.length && !task?.snapshot) return;
    const items = [];
    // Drive 子目录可能需要首次创建，先顺序解析位置，再交给运行时并发传输。
    for (const model of models) {
      const location = await this.drive.modelLocation(workspaceId, model.category, model.name);
      items.push({ model, location });
    }
    const results = z
      .array(
        z.object({
          size: z.number().int().positive(),
          md5: z
            .string()
            .regex(/^[a-f0-9]{32}$/)
            .optional(),
        }),
      )
      .length(items.length)
      .parse(
        await (onProgress
          ? ssh.run(
              task?.snapshot ? 'prepareGeneration' : 'models',
              {
                items: items.map(({ model, location }) => ({ model, file: location.file })),
                driveToken,
                ...(task?.snapshot ? { snapshot: task.snapshot } : {}),
              },
              onProgress,
            )
          : ssh.run(task?.snapshot ? 'prepareGeneration' : 'models', {
              items: items.map(({ model, location }) => ({ model, file: location.file })),
              driveToken,
              ...(task?.snapshot ? { snapshot: task.snapshot } : {}),
            })),
      );
    for (const [index, { model, location }] of items.entries()) {
      const staged = results[index];
      if (model.cache && !location.file) {
        const upload = async () => {
          if (task) {
            // 等待回存期间，另一条手动下载可能已经写入了同一个 Drive 文件。
            const existing = (
              await this.drive.modelLocation(workspaceId, model.category, model.name)
            ).file;
            if (existing) {
              if (
                existing.size === String(staged.size) &&
                (!staged.md5 || existing.md5Checksum === staged.md5)
              )
                return;
              throw new StudioError('DRIVE_CONFLICT', '缓存目录已存在其他版本：' + model.name);
            }
          }
          if (task) this.appendStartLog('缓存模型到 Drive · ' + model.name);
          else record('缓存模型到 Drive · ' + model.name);
          const id = await this.drive.generateId();
          const uploadUrl = await this.drive.uploadUrl(
            id,
            model.name.split('/').at(-1)!,
            staged.size,
            location.parent,
          );
          const uploaded = z
            .object({
              md5: z
                .string()
                .regex(/^[a-f0-9]{32}$/)
                .optional(),
            })
            .optional()
            .parse(await ssh.run('uploadModel', { model, uploadUrl, ...staged }));
          const expectedMd5 = uploaded?.md5 ?? staged.md5;
          const saved = await this.drive.file(id);
          if (
            (expectedMd5 && saved.md5Checksum !== expectedMd5) ||
            saved.size !== String(staged.size)
          )
            throw new StudioError('DRIVE_VERIFY', '模型缓存校验失败：' + model.name);
        };
        if (task) this.deferredUploads.push(upload);
        else await upload();
      }
    }
  }
  private async connection(machine: Machine) {
    if (!this.ssh?.alive || this.sshMachineId !== machine.id) {
      this.ssh?.close();
      const runtime = await this.request('v1beta/runtimes/' + machine.id);
      this.ssh = await connectColabSsh(
        z.object({ url: z.string().url(), token: z.string().min(1) }).parse(runtime.connectionInfo),
      );
      this.localUrl = undefined;
      this.sshMachineId = machine.id;
    }
    return this.ssh;
  }
  private reservedTunnelPorts() {
    // 本机 ComfyUI 即使尚未启动，也要为设置中登记的端口留出位置。
    const reservedPorts = new Set<number>([8188]);
    for (const service of this.db.list<ComfyService>('comfy_service')) {
      if (service.deletedAt || service.cloud || service.runningHub || service.colab) continue;
      const url = URL.parse(service.baseUrl);
      if (url) reservedPorts.add(Number(url.port || (url.protocol === 'https:' ? 443 : 80)));
    }
    return reservedPorts;
  }
  async setTunnelPort(port: number | null) {
    if (this.busy) throw new StudioError('COLAB_BUSY', '请等待当前操作完成。');
    if (port !== null && !isColabTunnelPort(port))
      throw new StudioError('COLAB_TUNNEL', '请输入 1 到 65535 之间的整数端口。');
    const reservedPorts = this.reservedTunnelPorts();
    if (port !== null && reservedPorts.has(port))
      throw new StudioError('COLAB_TUNNEL', `端口 ${port} 已为本机 ComfyUI 预留，请选择其他端口。`);
    this.busy = true;
    try {
      const machine = this.config().machine;
      if (machine && this.ssh?.alive && this.sshMachineId === machine.id && this.localUrl)
        await this.openTunnel(machine, this.ssh, port, reservedPorts);
      this.db.put('preference', 'colab-tunnel-port', { port });
      return this.state();
    } finally {
      this.busy = false;
    }
  }
  private async openTunnel(
    machine: Machine,
    ssh: ColabSsh,
    fixedPort = this.configuredTunnelPort(),
    reservedPorts = this.reservedTunnelPorts(),
  ) {
    this.localUrl = await ssh.tunnel(machine.tunnelPort, reservedPorts, fixedPort);
    const port = Number(new URL(this.localUrl).port || 80);
    if (machine.tunnelPort !== port) {
      machine.tunnelPort = port;
      this.save({ ...this.config(), machine });
    }
  }
  private async uploadSnapshot(ssh: ColabSsh, size: number, md5: string, id: string) {
    const workspace = this.config().workspace;
    if (!workspace) throw new StudioError('DRIVE_FOLDER', '请先选择 Drive 工作目录。');
    const previous = await this.drive.existing(id);
    if (previous?.size === String(size) && previous.md5Checksum === md5) return previous;
    if (previous)
      throw new StudioError('DRIVE_CONFLICT', 'Drive 文件已变更，请保留本机文件并重新核对。');
    const uploadUrl = await this.drive.uploadUrl(
      id,
      'ComfyUI_bundle.tar.zst',
      size,
      workspace.snapshots,
    );
    await ssh.run('upload', { size, md5, uploadUrl });
    const uploaded = await this.drive.file(id);
    if (uploaded.size !== String(size) || uploaded.md5Checksum !== md5)
      throw new StudioError('DRIVE_VERIFY', '快照上传校验失败。');
    return uploaded;
  }
  async workflow(action: ColabScriptAction | 'tunnel') {
    if (this.busy) throw new StudioError('COLAB_BUSY', '请等待当前操作完成。');
    const config = this.config();
    const machine = config.machine;
    if (machine?.phase !== 'running') throw new StudioError('COLAB_OFF', '请先开机。');
    if (!this.account()?.driveGranted)
      throw new StudioError('DRIVE_AUTH', '请重新授权并勾选 Drive 文件访问权限。');
    this.busy = true;
    if (action === 'start') this.startingWorkflow = true;
    const lines: string[] | undefined = action === 'tunnel' ? undefined : (this.logs[action] = []);
    const record = (message: string) => {
      if (!lines) return;
      lines.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + message);
      if (lines.length > 300) lines.shift();
    };
    let buildStage = '检查工作目录';
    record(buildStage);
    this.currentTask = {
      build: '构建环境快照',
      capture: '更新环境快照',
      upgrade: '升级环境快照',
      start: '恢复环境并启动',
      tunnel: '连接本地隧道',
    }[action];
    try {
      if (action !== 'tunnel' && !config.workspace)
        throw new StudioError('DRIVE_FOLDER', '请先选择 Drive 工作目录。');
      // 每台机器共用一个本地快照包。上传中断后只恢复同一操作，避免另一操作替换待上传的内容。
      if (
        action !== 'tunnel' &&
        machine.pendingSnapshot &&
        machine.pendingSnapshot.action !== action
      )
        throw new StudioError(
          'DRIVE_UPLOAD',
          `快照尚未上传完成，请重试「${colabScriptLabels[machine.pendingSnapshot.action]}」。`,
        );
      if (config.workspace && (action === 'start' || action === 'upgrade')) {
        Object.assign(config, await this.drive.inventory(config.workspace));
        this.save(config);
      }
      buildStage = '连接 Colab SSH';
      record(buildStage);
      const ssh = await this.connection(machine);
      ssh.onProgress = record;
      ssh.progress = undefined;
      if (action === 'tunnel') {
        await this.openTunnel(machine, ssh);
      } else {
        let driveToken: string | undefined;
        if (action === 'start' || (action === 'upgrade' && !machine.pendingSnapshot)) {
          if (!config.snapshot)
            throw new StudioError('DRIVE_FILE', '工作目录中没有快照，请先构建环境快照。');
          driveToken = await this.driveAccessToken(record);
          if (!driveToken && !(await ssh.run('environment')).ready)
            await ssh.stageSnapshot(await this.drive.download(config.snapshot.id));
        }
        if (action === 'start') {
          if (!config.spec) throw new StudioError('COLAB_SPEC', '缺少当前运行时的机型信息。');
          const device = config.spec.variant === 'VARIANT_CPU' ? 'cpu' : 'cuda';
          record(device === 'cpu' ? '使用 CPU 模式启动' : '使用显卡模式启动');
          machine.protectOutputs = true;
          this.save({ ...config, machine });
          const library = this.library(config);
          const unreadyStartupModels = library.models.filter(
            (item) =>
              !this.isModelReady(machine.id, item) && !this.libraryJobs.has(dependencyKey(item)),
          );
          if (unreadyStartupModels.length) {
            record(
              `同步恢复 ComfyUI 与后台模型下载（共 ${unreadyStartupModels.length} 个开机模型，将依次排队下载）`,
            );
            this.pendingStartupModels = {
              runtimeId: machine.id,
              workspaceId: config.workspace!.id,
              models: library.models,
            };
            this.startParallelStartupModel(
              machine.id,
              config.workspace!.id,
              unreadyStartupModels[0],
              ssh,
              driveToken,
            );
          }
          await ssh.run('prepareStart', { snapshot: config.snapshot, driveToken });
          await this.preparePlugins(library, ssh);
          await ssh.run('start', { device });
          record('连接本地隧道');
          await this.openTunnel(machine, ssh);
        } else {
          if (machine.protectOutputs && action !== 'capture')
            throw new StudioError('COLAB_BUSY', '请使用独立的构建机器升级快照。');
          if (!machine.pendingSnapshot) {
            buildStage = '向 Drive 申请快照文件编号';
            record(buildStage);
            const id = await this.drive.generateId();
            buildStage = action === 'capture' ? '打包当前部署的环境' : '在运行时构建环境';
            const file = z
              .object({
                size: z.number().int().positive(),
                md5: z.string().regex(/^[a-f0-9]{32}$/),
              })
              .parse(
                await ssh.run(
                  action,
                  action === 'capture' ? {} : { snapshot: config.snapshot, driveToken },
                ),
              );
            machine.pendingSnapshot = { ...file, id, action };
            this.save({ ...config, machine });
          }
          const pending = machine.pendingSnapshot;
          buildStage = '上传并校验 Drive 快照';
          record(buildStage);
          const snapshot = await this.uploadSnapshot(ssh, pending.size, pending.md5, pending.id);
          delete machine.pendingSnapshot;
          this.save({ ...config, machine, snapshot });
        }
      }
      record('执行完成');
      return this.state();
    } catch (error) {
      const message =
        error instanceof StudioError
          ? error.message
          : error instanceof Error && error.message === 'fetch failed'
            ? '网络请求失败，请检查连接。'
            : '操作失败，请检查运行时和网络。';
      record('失败：' + (action === 'build' ? buildStage + ' · ' : '') + message);
      if (action !== 'build') throw error;
      throw new StudioError(
        error instanceof StudioError ? error.code : 'COLAB_BUILD',
        buildStage + '失败：' + message,
      );
    } finally {
      if (this.ssh) this.ssh.onProgress = undefined;
      this.currentTask = undefined;
      if (action === 'start') this.startingWorkflow = false;
      if (!this.stoppingMachine) this.busy = false;
      if (action === 'start' && !this.stoppingMachine && this.pendingStartupModels) {
        this.resumeStartupDownloads();
      }
    }
  }
  dispose() {
    this.disposed = true;
    this.clearBootTimer();
    this.ssh?.close();
  }
  private async driveAccessToken(record?: (line: string) => void) {
    const picker = this.secrets.get('colab-drive-picker');
    if (picker) {
      const parsed = pickerCredentials.parse(JSON.parse(picker));
      if (
        this.driveToken &&
        this.driveToken.refreshToken === parsed.refresh_token &&
        this.driveToken.expires > Date.now()
      )
        return this.driveToken.value;
      try {
        const grant = await driveOnlyToken(parsed);
        const nextRefreshToken = grant.refreshToken ?? parsed.refresh_token;
        if (grant.refreshToken && grant.refreshToken !== parsed.refresh_token) {
          this.secrets.set(
            'colab-drive-picker',
            JSON.stringify({ ...parsed, refresh_token: grant.refreshToken }),
          );
        }
        this.driveToken = {
          value: grant.accessToken,
          expires: grant.expiresAt,
          refreshToken: nextRefreshToken,
        };
        return grant.accessToken;
      } catch (error) {
        // 旧版文件选择器专用刷新令牌过期时清理缓存，自动改用主账号短期访问令牌直连 Drive，不再要求二次授权。
        if (
          error instanceof StudioError &&
          (error.code === 'DRIVE_AUTH' || error.code === 'DRIVE_SCOPE')
        ) {
          this.driveToken = undefined;
          this.secrets.set('colab-drive-picker', '');
          record?.('旧版 Drive 选择器令牌已失效，已自动切换为主账号令牌直连 Drive');
        } else {
          throw error;
        }
      }
    }
    // 一次性授权模式下直接使用主账号的短期 access_token（已含 drive.file）让用户自己的 Colab 容器高速直连 Drive。
    if (this.account()?.driveGranted) return this.accessToken();
    return undefined;
  }
  private async accessToken(forceRefresh = false) {
    if (!forceRefresh && this.token && this.token.expires > Date.now()) return this.token.value;
    if (forceRefresh) this.token = undefined;
    const account = this.account();
    if (!account) throw new StudioError('COLAB_OPERATION_FAILED', '请先连接 Google 账号。');
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: account.client_id,
        client_secret: account.client_secret,
        refresh_token: account.refresh_token,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const errorCode = typeof body?.error === 'string' ? body.error : '';
      if (
        response.status === 401 ||
        errorCode === 'invalid_grant' ||
        errorCode === 'unauthorized_client'
      )
        throw new StudioError(
          'COLAB_OPERATION_FAILED',
          'Google 授权已失效，请重新连接 Google 账号（若 OAuth 应用处于测试模式，刷新令牌会在 7 天后过期）。',
        );
      throw new StudioError(
        'COLAB_OPERATION_FAILED',
        'Google 令牌刷新失败（' + response.status + '），请检查网络后重试。',
      );
    }
    const result = z
      .object({
        access_token: z.string(),
        expires_in: z.number(),
        refresh_token: z.string().optional(),
        scope: z.string().optional(),
      })
      .parse(await response.json());
    checkColabGrant(result.scope);
    if (result.refresh_token && result.refresh_token !== account.refresh_token) {
      this.secrets.set(
        'colab-account',
        JSON.stringify({ ...account, refresh_token: result.refresh_token }),
      );
    }
    this.token = {
      value: result.access_token,
      expires: Date.now() + Math.max(60, result.expires_in - 60) * 1000,
    };
    return result.access_token;
  }
  private async request(path: string, method = 'GET', body?: unknown) {
    const token = await this.accessToken();
    const response = await fetch('https://colaboratory.googleapis.com/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      if (response.status === 401) this.token = undefined;
      const detail = await response.json().catch(() => null);
      if (
        response.status === 403 &&
        (detail?.error?.details?.some(
          (entry: { reason?: string }) => entry?.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
        ) ||
          /insufficient authentication scopes/i.test(detail?.error?.message ?? ''))
      ) {
        this.token = undefined;
        throw colabPermissionError();
      }
      throw new GoogleError(
        response.status,
        'Colab 请求失败（' + response.status + '）' + (detail?.error?.message ?? ''),
      );
    }
    return response.json();
  }
  async specs() {
    const result = z
      .object({
        runtimeSpecs: z
          .array(z.object({ eligible: z.boolean().optional(), key: z.unknown() }))
          .optional(),
      })
      .parse(await this.request('v1beta/runtimespecs'));
    return (result.runtimeSpecs ?? [])
      .filter((item) => item.eligible)
      .map((item) => specSchema.parse(item.key));
  }
  select(input: unknown) {
    if (isColabBootRetryActive(this.bootRetry))
      throw new StudioError('COLAB_OPERATION_FAILED', '请先取消持续开机重试再更改机型。');
    if (this.busy || this.config().machine)
      throw new StudioError('COLAB_OPERATION_FAILED', '请先释放当前机器再更改机型。');
    this.save({ ...this.config(), spec: specSchema.parse(input) });
    return this.state();
  }
  private clearBootTimer() {
    if (!this.bootTimer) return;
    clearTimeout(this.bootTimer);
    this.bootTimer = undefined;
  }
  private retryCurrent(id: string) {
    return !this.disposed && this.bootRetry?.id === id && isColabBootRetryActive(this.bootRetry);
  }
  private queueBootAttempt(id: string, delay: number) {
    this.clearBootTimer();
    this.bootTimer = setTimeout(() => {
      this.bootTimer = undefined;
      void this.runBootAttempt(id).catch(() => {});
    }, delay);
  }
  startBootRetry() {
    if (this.disposed) throw new StudioError('COLAB_OPERATION_FAILED', 'Colab 服务已停止。');
    if (isColabBootRetryActive(this.bootRetry)) return this.state();
    const config = this.config();
    if (!this.account()) throw new StudioError('COLAB_OPERATION_FAILED', '请先连接 Google 账号。');
    if (!config.spec) throw new StudioError('COLAB_OPERATION_FAILED', '请先选择机型。');
    if (config.machine?.phase === 'running') return this.state();
    if (config.machine?.phase === 'stopping')
      throw new StudioError('COLAB_OPERATION_FAILED', '正在释放当前机器，请稍后再试。');
    if (this.generationBoot(config))
      throw new StudioError('COLAB_BUSY', '视频任务正在自动开机，无需重复启动。');
    const id = randomUUID();
    this.bootRetry = { id, attempts: 0, status: 'attempting' };
    this.queueBootAttempt(id, 0);
    return this.state();
  }
  cancelBootRetry() {
    this.clearBootTimer();
    if (!isColabBootRetryActive(this.bootRetry)) return this.state();
    this.bootRetry = {
      ...this.bootRetry!,
      status: 'cancelled',
      nextAttemptAt: undefined,
      endedAt: new Date().toISOString(),
    };
    return this.state();
  }
  private async runBootAttempt(id: string) {
    if (!this.retryCurrent(id)) return;
    if (this.busy) {
      this.queueBootAttempt(id, 500);
      return;
    }
    this.busy = true;
    try {
      if (!this.retryCurrent(id)) return;
      const machine = this.config().machine;
      if (machine?.phase === 'running') {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'accepted',
          nextAttemptAt: undefined,
          endedAt: new Date().toISOString(),
        };
        return;
      }
      if (machine?.phase === 'stopping') {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'stopped',
          nextAttemptAt: undefined,
          endedAt: new Date().toISOString(),
          error: '正在释放当前机器。',
        };
        return;
      }
      if (!machine) {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'attempting',
          attempts: this.bootRetry!.attempts + 1,
          nextAttemptAt: undefined,
          error: undefined,
        };
        await this.updateMachine('start', true, true);
      } else {
        await this.updateMachine('refresh', true, true);
      }
      if (!this.retryCurrent(id)) return;
      const phase = this.config().machine?.phase;
      if (phase === 'running') {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'accepted',
          nextAttemptAt: undefined,
          endedAt: new Date().toISOString(),
        };
      } else if (phase === 'starting') {
        // Google 异步开机仍在排队分配中，每 2 秒轮询当前 operation，避免重复创建计费实例。
        this.bootRetry = { ...this.bootRetry!, status: 'attempting', nextAttemptAt: undefined };
        this.queueBootAttempt(id, 2_000);
      } else {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'waiting',
          nextAttemptAt: new Date(Date.now() + allocationRetryMs).toISOString(),
        };
        this.queueBootAttempt(id, allocationRetryMs);
      }
    } catch (error) {
      if (!this.retryCurrent(id)) return;
      if (error instanceof StudioError && error.code === 'COLAB_CAPACITY') {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'waiting',
          nextAttemptAt: new Date(Date.now() + allocationRetryMs).toISOString(),
          error: error.message,
        };
        this.queueBootAttempt(id, allocationRetryMs);
      } else {
        this.bootRetry = {
          ...this.bootRetry!,
          status: 'stopped',
          nextAttemptAt: undefined,
          endedAt: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } finally {
      this.busy = false;
      this.triggerAutoStartComfyIfNeeded();
    }
  }
  private triggerAutoStartComfyIfNeeded() {
    const runtimeId = this.pendingAutoStartComfyId;
    if (!runtimeId || this.disposed || this.busy) return;
    this.pendingAutoStartComfyId = undefined;
    const config = this.config();
    if (
      config.machine?.id !== runtimeId ||
      config.machine.phase !== 'running' ||
      config.machine.pendingSnapshot ||
      !config.workspace ||
      !config.snapshot ||
      !config.spec ||
      !this.account()?.driveGranted ||
      (this.preparation && !this.preparation.finished)
    ) {
      return;
    }
    void this.workflow('start').catch(() => {
      // 自动启动 ComfyUI 失败会写入 start 执行日志，用户可在环境脚本页查看或手动重试。
    });
  }
  async update(action: 'start' | 'stop' | 'refresh') {
    if (action === 'start') {
      if (isColabBootRetryActive(this.bootRetry))
        throw new StudioError('COLAB_BUSY', '正在持续重试开机。');
      this.bootRetry = undefined;
    }
    const canPreemptForStop =
      action === 'stop' && !this.stoppingMachine && (this.startingWorkflow || this.draining);
    if (this.busy && !canPreemptForStop)
      throw new StudioError('COLAB_OPERATION_FAILED', '正在同步 Colab 状态。');
    const preempted = this.busy && canPreemptForStop;
    this.busy = true;
    if (action === 'stop') {
      this.stoppingMachine = true;
      // 关机时取消尚未开始的开机模型预下载与延迟回存，允许直接中止环境恢复并释放实例。
      this.pendingStartupModels = undefined;
      this.activeStartupPrefetch = undefined;
      this.deferredUploads = [];
      for (const entry of this.libraryQueue.splice(0)) {
        entry.job.status = 'cancelled';
        entry.finish({ applied: false, cancelled: true });
      }
    }
    let completed = false;
    try {
      await this.updateMachine(action, true, action !== 'stop');
      completed = true;
    } finally {
      if (action === 'stop') this.stoppingMachine = false;
      if (!preempted || (!this.startingWorkflow && !this.draining)) {
        this.busy = false;
      }
      if (completed) this.triggerAutoStartComfyIfNeeded();
    }
    return this.state();
  }
  private async updateMachine(
    action: 'start' | 'stop' | 'refresh',
    reopenTunnel = true,
    allowAutoStartComfy = true,
  ) {
    const config = this.config();
    let machine = config.machine;
    if (action === 'start' && !machine) {
      if (!config.spec) throw new StudioError('COLAB_OPERATION_FAILED', '请先选择机型。');
      const available = await this.specs();
      if (!available.some((spec) => JSON.stringify(spec) === JSON.stringify(config.spec)))
        throw new StudioError('COLAB_OPERATION_FAILED', '该机型当前不可用，请重新选择。');
      const accelerator = config.spec.variant === 'VARIANT_CPU' ? 'cpu' : config.spec.accelerator;
      // Colab 资源名最多 63 个字符；保留机型和随机后缀，方便辨认同账号下的实例。
      const model = accelerator
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 32)
        .replace(/^-+|-+$/g, '');
      machine = {
        id: 'mk-video-studio-' + (model || 'runtime') + '-' + randomUUID().slice(0, 8),
        requestId: randomUUID(),
        phase: 'starting',
        autoStartComfy: allowAutoStartComfy || undefined,
      };
      this.save({ ...config, machine });
    }
    if (!machine) return this.state();
    const path = 'v1beta/runtimes/' + machine.id;
    if (action === 'stop' && machine.phase === 'starting')
      throw new StudioError('COLAB_OPERATION_FAILED', '请等待开机结果后再关机。');
    if (action === 'stop' || machine.phase === 'stopping') {
      if (machine.pendingSnapshot)
        throw new StudioError(
          'DRIVE_UPLOAD',
          `快照尚未上传完成，请重试「${colabScriptLabels[machine.pendingSnapshot.action]}」。`,
        );
      if (machine.protectOutputs && machine.phase === 'stopping') {
        // 删除响应可能在途中丢失。机器若还在，仍需检查生成队列。
        try {
          await this.request(path);
        } catch (error) {
          if (!(error instanceof GoogleError && error.status === 404)) throw error;
          this.ssh?.close();
          this.localUrl = undefined;
          recordCloudSessionEnd(this.db, 'colab', {
            unitPricePerHour: this.configuredHourlyCredits(),
            priceUnit: 'credits',
          });
          this.save({ ...config, machine: undefined });
          return this.state();
        }
      }
      // 环境尚在恢复中（ComfyUI 未就绪）时没有待保护的生成队列，可直接断开 SSH 并释放实例。
      if (machine.protectOutputs && !this.startingWorkflow && this.endpoint()) {
        const ssh = await this.connection(machine);
        if (!(await ssh.run('idle')).idle)
          throw new StudioError('COLAB_BUSY', '有生成任务正在执行或排队，暂不能释放。');
      }
      this.save({ ...config, machine: { ...machine, phase: 'stopping' } });
      this.ssh?.close();
      this.localUrl = undefined;
      await this.request(path + '?allowMissing=true', 'DELETE');
      recordCloudSessionEnd(this.db, 'colab', {
        unitPricePerHour: this.configuredHourlyCredits(),
        priceUnit: 'credits',
      });
      this.save({ ...config, machine: undefined });
    } else if (machine.phase === 'starting') {
      let result;
      try {
        result = machine.operation
          ? await this.request('v1/' + machine.operation)
          : await this.request(
              'v1beta/runtimes?runtimeId=' + machine.id + '&requestId=' + machine.requestId,
              'POST',
              { runtimeSpec: config.spec },
            );
      } catch (error) {
        if (error instanceof GoogleError && machine.operation && error.status === 404) {
          // 操作记录过期后先核对这台机器，避免把仍在计费的实例遗忘。
          try {
            await this.request(path);
            const shouldAutoStart = allowAutoStartComfy && !!machine.autoStartComfy;
            this.save({
              ...config,
              machine: { ...machine, phase: 'running', autoStartComfy: undefined },
            });
            if (shouldAutoStart) this.pendingAutoStartComfyId = machine.id;
            recordCloudSessionStart(this.db, {
              provider: 'colab',
              targetKey: 'colab',
              instanceId: machine.id,
              label: config.spec ? colabSpecLabel(config.spec) : undefined,
              unitPricePerHour: this.configuredHourlyCredits(),
              priceUnit: 'credits',
            });
          } catch (check) {
            if (!(check instanceof GoogleError && check.status === 404)) throw check;
            recordCloudSessionEnd(this.db, 'colab', {
              unitPricePerHour: this.configuredHourlyCredits(),
              priceUnit: 'credits',
            });
            this.save({ ...config, machine: undefined });
          }
          return this.state();
        }
        if (
          error instanceof GoogleError &&
          !machine.operation &&
          [400, 403, 429].includes(error.status)
        ) {
          this.save({ ...config, machine: undefined });
          if (isAllocationCapacityError(error.message))
            throw new StudioError('COLAB_CAPACITY', error.message);
        }
        throw error;
      }
      const operation = operationSchema.parse(result);
      if (operation.error) {
        this.save({ ...config, machine: undefined });
        const reason = operation.error.details?.find(
          (detail) => detail['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo',
        )?.reason;
        // Google 的结构化原因优先。同一段资源不足文案可能对应库存、配额或并发会话限制。
        const capacity = reason
          ? reason === 'NO_RUNTIMES'
          : isAllocationCapacityError(operation.error.message);
        throw new StudioError(
          capacity ? 'COLAB_CAPACITY' : 'COLAB_OPERATION_FAILED',
          reason ? `${operation.error.message}（${reason}）` : operation.error.message,
        );
      }
      const shouldAutoStart = operation.done && allowAutoStartComfy && !!machine.autoStartComfy;
      this.save({
        ...config,
        machine: {
          ...machine,
          operation: operation.name,
          phase: operation.done ? 'running' : 'starting',
          autoStartComfy: operation.done ? undefined : machine.autoStartComfy,
        },
      });
      if (shouldAutoStart) this.pendingAutoStartComfyId = machine.id;
      if (operation.done) {
        recordCloudSessionStart(this.db, {
          provider: 'colab',
          targetKey: 'colab',
          instanceId: machine.id,
          label: config.spec ? colabSpecLabel(config.spec) : undefined,
          unitPricePerHour: this.configuredHourlyCredits(),
          priceUnit: 'credits',
        });
      }
    } else {
      try {
        await this.request(path);
      } catch (error) {
        if (!(error instanceof GoogleError && error.status === 404)) throw error;
        this.ssh?.close();
        recordCloudSessionEnd(this.db, 'colab', {
          unitPricePerHour: this.configuredHourlyCredits(),
          priceUnit: 'credits',
        });
        this.save({ ...config, machine: undefined });
        return this.state();
      }
      if (reopenTunnel && machine.tunnelPort && (!this.localUrl || !this.ssh?.alive))
        await this.openTunnel(machine, await this.connection(machine));
    }
    return this.state();
  }
}
