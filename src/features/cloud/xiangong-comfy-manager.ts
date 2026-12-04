/** 仙宫云实例的 ComfyUI 远程管理：通过 SSH 同步共享插件、自动补齐缺失模型并在空闲时重启 ComfyUI。 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  dependencyKey,
  modelCatalog,
  xiangongLibraryChange,
  type ColabModel,
  type ModelDownloadJob,
  type PluginJob,
  type XiangongLibraryChange,
} from '../../shared/colab-library';
import { assert, StudioError, type ComfyService, type Job } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import {
  cloudPlugins,
  pluginSources,
  registeredModels,
  setCloudPlugin,
} from '../comfy/source-catalog';
import { ComfyClient } from '../jobs/comfy-client';
import type { SettingsService } from '../settings/service';
import { matchDependency, type ModelDependency } from '../workflows/model-dependencies';
import { connectXiangongSsh, type XiangongSshConnection } from './xiangong-ssh';
import {
  cloudKey,
  type CloudBinding,
  type CloudRuntime,
  type XiangongComfyState,
  type XiangongEnvironmentInfo,
  type XiangongSshConfig,
} from './types';

export type XiangongPreparation =
  { status: 'waiting_service'; detail: string } | { status: 'ready' };

export type XiangongGenerationRequest = {
  serviceId: string;
  jobId: string;
  dependencies: ModelDependency[];
  active: () => boolean;
};

type LibraryJob = PluginJob | ModelDownloadJob;
type LibraryResult = {
  applied: boolean;
  cancelled?: boolean;
  restarted?: boolean;
  restartPending?: boolean;
};

type QueueEntry = {
  job: LibraryJob;
  serviceId: string;
  finish: (value: LibraryResult) => void;
  fail: (error: unknown) => void;
};

type PreparationRun = {
  jobId: string;
  serviceId: string;
  result: XiangongPreparation;
  finished: boolean;
  error?: Error;
  active: () => boolean;
  /** 缺失模型地址导致暂停时记录依赖项与下次巡检时间，避免每轮 tick 重复通过 SSH 扫描磁盘。 */
  missingCatalogDeps?: ModelDependency[];
  recheckAt?: number;
};

interface InstanceSession {
  targetKey: string;
  ssh?: XiangongSshConnection;
  environment?: XiangongEnvironmentInfo;
  libraryJobs: Map<string, LibraryJob>;
  libraryQueue: QueueEntry[];
  activeLibraryJob?: LibraryJob;
  draining: boolean;
  busy: boolean;
  currentTask?: string;
  progress?: string;
  error?: string;
  readyModelKeys: Set<string>;
  syncedPluginFingerprint?: string;
  restartPending: boolean;
  restartingComfy: boolean;
  priorityPreparation?: () => Promise<void>;
  preparation?: PreparationRun;
  prefetchJobId?: string;
  prefetchRunning: boolean;
}

const ACTIVE_COMFY_JOB_STATUSES = new Set<Job['status']>([
  'uploading',
  'submitting',
  'unknown',
  'queued',
  'running',
  'downloading',
]);

const inspectResponseSchema = z.object({
  comfyDir: z.string(),
  pythonPath: z.string(),
  modelsDir: z.string(),
  customNodesDir: z.string(),
  installedRepos: z.array(z.string()),
  installedFolders: z.array(z.string()),
  comfyRunning: z.boolean(),
});

const checkModelsResponseSchema = z.object({
  existing: z.array(z.object({ name: z.string(), category: z.string().nullable().optional() })),
  missing: z.array(z.object({ name: z.string(), category: z.string().nullable().optional() })),
});

const stageModelsResponseSchema = z.array(
  z.object({
    size: z.number().int().nonnegative(),
    reused: z.boolean().optional(),
  }),
);

export type XiangongSshConnector = (config: XiangongSshConfig) => Promise<XiangongSshConnection>;

export class XiangongComfyManager {
  private sessions = new Map<string, InstanceSession>();
  private disposed = false;
  private lastProgressEmitAt = 0;

  constructor(
    private db: StudioDb,
    private settings: SettingsService,
    private notify: (event: unknown) => void,
    private getSshConfig: (binding: CloudBinding) => Promise<XiangongSshConfig>,
    private sshConnector: XiangongSshConnector = connectXiangongSsh,
  ) {}

  private session(binding: CloudBinding): InstanceSession {
    const key = cloudKey(binding);
    let existing = this.sessions.get(key);
    if (!existing) {
      existing = {
        targetKey: key,
        libraryJobs: new Map(),
        libraryQueue: [],
        draining: false,
        busy: false,
        readyModelKeys: new Set(),
        restartPending: false,
        restartingComfy: false,
        prefetchRunning: false,
      };
      this.sessions.set(key, existing);
    }
    return existing;
  }

  private emitUpdate() {
    this.lastProgressEmitAt = Date.now();
    this.notify({ type: 'cloud.updated' });
  }

  /** 进度文本刷新做轻量节流，避免 pip/git 高频输出刷爆 IPC 事件。 */
  private emitProgressUpdate() {
    const now = Date.now();
    if (now - this.lastProgressEmitAt < 300) return;
    this.lastProgressEmitAt = now;
    this.notify({ type: 'cloud.updated' });
  }

  private binding(serviceId: string): CloudBinding {
    const service = this.settings.resolveComfyForManagement(serviceId);
    assert(
      service.cloud?.provider === 'xiangong',
      'CLOUD_NOT_CONNECTED',
      '此服务未关联仙宫云实例。',
    );
    return service.cloud;
  }

  private instanceServices(binding: CloudBinding): ComfyService[] {
    const targetKey = cloudKey(binding);
    return this.settings
      .list()
      .services.filter((service) => service.cloud && cloudKey(service.cloud) === targetKey);
  }

  private isInstanceRunning(binding: CloudBinding): boolean {
    const runtime = this.db.get<CloudRuntime>('cloud_runtime', cloudKey(binding))?.data;
    return runtime?.instance?.status === 'running';
  }

  private desiredPlugins() {
    const allowedSources = new Set(pluginSources(this.db).map((repo) => repo.toLowerCase()));
    return cloudPlugins(this.db).filter(
      (item) => item.installed && allowedSources.has(item.repo.toLowerCase()),
    );
  }

  private pluginFingerprint(plugins: { repo: string }[]) {
    return plugins
      .map((item) => item.repo.toLowerCase())
      .sort()
      .join('\n');
  }

  private downloadCatalog() {
    return modelCatalog(registeredModels(this.db));
  }

  private async connection(binding: CloudBinding, session: InstanceSession) {
    if (!session.ssh?.alive) {
      session.ssh?.close();
      const sshConfig = await this.getSshConfig(binding);
      session.ssh = await this.sshConnector(sshConfig);
    }
    return session.ssh;
  }

  private parseEnvironment(raw: unknown): XiangongEnvironmentInfo | undefined {
    const parsed = inspectResponseSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    return { ...parsed.data, checkedAt: new Date().toISOString() };
  }

  /**
   * 判断实例的 ComfyUI 当前是否有运行中或排队中的任务。
   * 本地已提交任务与远端 /queue 任一忙碌，或无法确认远端队列状态，都视为忙碌，绝不中断生成。
   */
  private async hasActiveComfyTasks(binding: CloudBinding): Promise<boolean> {
    const services = this.instanceServices(binding);
    const serviceIds = new Set(services.map((service) => service.id));
    const hasLocalActive = this.db
      .list<Job>('job')
      .some(
        (job) =>
          !!job.snapshot.serviceId &&
          serviceIds.has(job.snapshot.serviceId) &&
          ACTIVE_COMFY_JOB_STATUSES.has(job.status),
      );
    if (hasLocalActive) return true;

    for (const service of services) {
      if (!service.enabled) continue;
      try {
        const resolved = this.settings.resolveComfyForManagement(service.id);
        const queue = await new ComfyClient(resolved).json('/queue');
        if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending)) {
          return true;
        }
        if (queue.queue_running.length > 0 || queue.queue_pending.length > 0) {
          return true;
        }
      } catch {
        // 无法确认远端队列时保守按忙碌处理，防止误杀正在执行外部任务的 ComfyUI。
        return true;
      }
    }
    return false;
  }

  private async restartComfyInternal(
    binding: CloudBinding,
    session: InstanceSession,
    onProgress?: (line: string) => void,
  ) {
    session.restartingComfy = true;
    const previousTask = session.currentTask;
    session.currentTask = '重启 ComfyUI';
    session.progress = '正在重启 ComfyUI 以加载插件变更';
    this.emitUpdate();
    const report = (line: string) => {
      session.progress = line;
      onProgress?.(line);
      this.emitUpdate();
    };
    try {
      const ssh = await this.connection(binding, session);
      await ssh.run('restartComfy', { comfyDir: binding.comfyDir }, report);
      // 远端进程重启后顺带确认一次 HTTP 入口恢复就绪。
      const services = this.instanceServices(binding);
      for (const service of services) {
        if (!service.enabled) continue;
        const resolved = this.settings.resolveComfyForManagement(service.id);
        const client = new ComfyClient(resolved);
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline && !this.disposed) {
          try {
            await client.ping();
            break;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
      }
      session.restartPending = false;
      session.error = undefined;
    } finally {
      session.restartingComfy = false;
      session.currentTask = previousTask;
      session.progress = undefined;
      this.emitUpdate();
    }
  }

  /** 若有挂起的 ComfyUI 重启且当前空闲，立即执行重启；若有任务运行则继续等待。 */
  async tryPendingRestart(binding: CloudBinding): Promise<boolean> {
    const session = this.sessions.get(cloudKey(binding));
    if (
      !session ||
      !session.restartPending ||
      session.restartingComfy ||
      session.busy ||
      session.draining ||
      this.disposed
    ) {
      return false;
    }
    if (!this.isInstanceRunning(binding)) {
      session.restartPending = false;
      this.emitUpdate();
      return false;
    }
    if (await this.hasActiveComfyTasks(binding)) return false;
    session.busy = true;
    try {
      await this.restartComfyInternal(binding, session);
      return true;
    } catch (error) {
      session.error = error instanceof Error ? error.message : '重启 ComfyUI 失败。';
      this.emitUpdate();
      return false;
    } finally {
      session.busy = false;
    }
  }

  hasPendingRestart(binding: CloudBinding): boolean {
    return !!this.sessions.get(cloudKey(binding))?.restartPending;
  }

  isBusy(binding: CloudBinding): boolean {
    const session = this.sessions.get(cloudKey(binding));
    if (!session) return false;
    return (
      session.busy ||
      session.draining ||
      session.restartingComfy ||
      session.prefetchRunning ||
      session.libraryQueue.length > 0 ||
      (!!session.preparation && !session.preparation.finished)
    );
  }

  /** 实例关机、释放或连接目录变更时清理会话状态与 SSH 连接。 */
  onInstanceStopped(binding: CloudBinding, cancelPending = false) {
    const session = this.sessions.get(cloudKey(binding));
    if (!session) return;
    session.ssh?.close();
    session.ssh = undefined;
    session.restartPending = false;
    session.restartingComfy = false;
    session.readyModelKeys.clear();
    session.syncedPluginFingerprint = undefined;
    session.environment = undefined;
    session.prefetchJobId = undefined;
    session.prefetchRunning = false;
    for (const [key, job] of session.libraryJobs) {
      if (job.kind === 'downloadModel' && job.status !== 'running') {
        session.libraryJobs.delete(key);
      }
    }
    if (cancelPending) {
      while (session.libraryQueue.length) {
        const entry = session.libraryQueue.shift()!;
        entry.job.status = 'cancelled';
        entry.finish({ applied: false, cancelled: true });
      }
    }
    this.emitUpdate();
  }

  /** 修改实例 ComfyUI 目录后重置缓存，下次操作重新探测新目录。 */
  onConfigChanged(binding: CloudBinding) {
    const session = this.sessions.get(cloudKey(binding));
    if (!session) return;
    session.environment = undefined;
    session.readyModelKeys.clear();
    session.syncedPluginFingerprint = undefined;
    session.error = undefined;
    this.emitUpdate();
  }

  state(serviceId: string): XiangongComfyState {
    const binding = this.binding(serviceId);
    const session = this.session(binding);
    const jobs = [...session.libraryJobs.values()];
    const active = session.activeLibraryJob;
    return {
      serviceId,
      instanceId: binding.instanceId,
      plugins: cloudPlugins(this.db),
      environment: session.environment,
      pluginJobs: jobs.filter((job): job is PluginJob => job.kind === 'plugin'),
      modelJobs: jobs.filter((job): job is ModelDownloadJob => job.kind === 'downloadModel'),
      queuedJobIds: session.libraryQueue.map(({ job }) => job.id),
      task: session.currentTask,
      progress: session.progress,
      downloadingModel:
        active?.kind === 'downloadModel' ? `${active.category}/${active.name}` : undefined,
      preparingGeneration: !!session.preparation && !session.preparation.finished,
      restartPending: session.restartPending,
      restartingComfy: session.restartingComfy,
      error: session.error,
    };
  }

  /** 返回所有已配置仙宫云服务的管理状态摘要，供云 GPU 卡片列表展示实时进度。 */
  listStates(): Record<string, XiangongComfyState> {
    const result: Record<string, XiangongComfyState> = {};
    for (const service of this.settings.list().services) {
      if (service.cloud?.provider === 'xiangong') {
        result[service.id] = this.state(service.id);
      }
    }
    return result;
  }

  /** 通过 SSH 探测实例中的 ComfyUI 目录、Python 路径和已安装插件目录。 */
  async inspect(serviceId: string): Promise<XiangongComfyState> {
    const binding = this.binding(serviceId);
    assert(this.isInstanceRunning(binding), 'CLOUD_NOT_RUNNING', '请先启动仙宫云实例。');
    const session = this.session(binding);
    const ssh = await this.connection(binding, session);
    const raw = await ssh.run('inspect', { comfyDir: binding.comfyDir });
    session.environment = this.parseEnvironment(raw);
    session.error = undefined;
    this.emitUpdate();
    return this.state(serviceId);
  }

  /** 手动或空闲时重启 ComfyUI；有任务正在运行时返回等待状态而不是强行中断。 */
  async restartComfy(serviceId: string): Promise<{ restarted: boolean; restartPending: boolean }> {
    const binding = this.binding(serviceId);
    assert(this.isInstanceRunning(binding), 'CLOUD_NOT_RUNNING', '请先启动仙宫云实例。');
    const session = this.session(binding);
    assert(!session.busy || session.restartingComfy, 'CLOUD_BUSY', '请等待当前管理任务完成。');
    if (await this.hasActiveComfyTasks(binding)) {
      session.restartPending = true;
      this.emitUpdate();
      return { restarted: false, restartPending: true };
    }
    session.busy = true;
    try {
      await this.restartComfyInternal(binding, session);
      return { restarted: true, restartPending: false };
    } finally {
      session.busy = false;
    }
  }

  async changeLibrary(serviceId: string, input: XiangongLibraryChange): Promise<LibraryResult> {
    const parsed = xiangongLibraryChange.safeParse(input);
    if (!parsed.success) {
      throw new StudioError('CLOUD_LIBRARY', '请检查 GitHub 仓库地址或模型信息。');
    }
    const change = parsed.data;
    const binding = this.binding(serviceId);
    const session = this.session(binding);

    if (change.kind === 'cancelModelDownload') {
      return this.cancelQueuedJob(session, change.id, 'downloadModel');
    }

    if (change.kind === 'syncPlugins') {
      return this.enqueueSyncPlugins(serviceId, binding, session);
    }

    if (session.busy && !session.draining) {
      throw new StudioError('CLOUD_BUSY', '请等待当前仙宫云管理任务完成。');
    }

    if (change.kind === 'downloadModel') {
      assert(this.isInstanceRunning(binding), 'CLOUD_NOT_RUNNING', '请先启动仙宫云实例。');
    }

    const key =
      change.kind === 'plugin' ? change.repo.toLowerCase() : `${change.category}/${change.name}`;
    const previous = session.libraryJobs.get(key);
    if (previous?.status === 'queued' || previous?.status === 'running') {
      throw new StudioError(
        'CLOUD_BUSY',
        change.kind === 'plugin' ? '该插件已在队列中。' : '该模型已在下载队列中。',
      );
    }

    const job: LibraryJob =
      change.kind === 'plugin'
        ? { ...change, id: randomUUID(), status: 'queued', lines: [] }
        : { ...change, id: randomUUID(), status: 'queued' };
    session.libraryJobs.delete(key);
    session.libraryJobs.set(key, job);
    this.emitUpdate();

    return new Promise((finish, fail) => {
      session.libraryQueue.push({ job, serviceId, finish, fail });
      if (!session.draining) void this.drainLibraryQueue(binding, session);
    });
  }

  private async enqueueSyncPlugins(
    serviceId: string,
    binding: CloudBinding,
    session: InstanceSession,
  ): Promise<LibraryResult> {
    assert(this.isInstanceRunning(binding), 'CLOUD_NOT_RUNNING', '请先启动仙宫云实例。');
    const desired = this.desiredPlugins();
    if (!desired.length) return { applied: false };

    const missing = desired.filter((item) => {
      const repoLower = item.repo.toLowerCase();
      const folderLower = item.repo.split('/').pop()!.toLowerCase();
      if (!session.environment) return true;
      return (
        !session.environment.installedRepos.includes(repoLower) &&
        !session.environment.installedFolders.includes(folderLower)
      );
    });
    if (!missing.length) {
      session.syncedPluginFingerprint = this.pluginFingerprint(desired);
      return { applied: false };
    }

    const tasks = missing
      .filter((item) => {
        const existing = session.libraryJobs.get(item.repo.toLowerCase());
        return !existing || (existing.status !== 'queued' && existing.status !== 'running');
      })
      .map((item) =>
        this.changeLibrary(serviceId, { kind: 'plugin', repo: item.repo, installed: true }),
      );
    if (!tasks.length) return { applied: false };
    const results = await Promise.all(tasks);
    return {
      applied: results.some((item) => item.applied),
      restarted: results.some((item) => item.restarted),
      restartPending: session.restartPending,
    };
  }

  cancelPlugin(serviceId: string, id: string): XiangongComfyState {
    const binding = this.binding(serviceId);
    const session = this.session(binding);
    this.cancelQueuedJob(session, id, 'plugin');
    return this.state(serviceId);
  }

  private cancelQueuedJob(session: InstanceSession, id: string, kind: LibraryJob['kind']) {
    const index = session.libraryQueue.findIndex(({ job }) => job.id === id && job.kind === kind);
    if (index < 0) throw new StudioError('CLOUD_BUSY', '该任务已开始或结束。');
    const [entry] = session.libraryQueue.splice(index, 1);
    entry.job.status = 'cancelled';
    const result: LibraryResult = { applied: false, cancelled: true };
    entry.finish(result);
    this.emitUpdate();
    return result;
  }

  private async drainLibraryQueue(binding: CloudBinding, session: InstanceSession) {
    session.busy = true;
    session.draining = true;
    try {
      while (session.priorityPreparation || session.libraryQueue.length) {
        session.activeLibraryJob = undefined;
        if (session.priorityPreparation) {
          const prepare = session.priorityPreparation;
          session.priorityPreparation = undefined;
          await prepare();
          continue;
        }
        const entry = session.libraryQueue.shift()!;
        const job = entry.job;
        session.activeLibraryJob = job;
        job.status = 'running';
        this.emitUpdate();
        try {
          const result =
            job.kind === 'plugin'
              ? await this.runPluginJob(binding, session, job)
              : await this.runDownloadModelJob(binding, session, job);
          job.status = 'done';
          entry.finish(result);
        } catch (error) {
          job.status = 'failed';
          if (job.kind === 'downloadModel') {
            job.error = error instanceof Error ? error.message : '模型下载失败。';
          }
          entry.fail(error);
        } finally {
          this.emitUpdate();
        }
      }
    } finally {
      session.activeLibraryJob = undefined;
      session.draining = false;
      session.busy = false;
      session.currentTask = undefined;
      session.progress = undefined;
      this.emitUpdate();
    }
  }

  private async runPluginJob(
    binding: CloudBinding,
    session: InstanceSession,
    job: PluginJob,
  ): Promise<LibraryResult> {
    const record = (line: string) => {
      job.lines.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + line);
      if (job.lines.length > 300) job.lines.shift();
      session.progress = line;
      this.emitProgressUpdate();
    };
    session.currentTask = job.installed ? '安装插件' : '移除插件';
    try {
      record(job.installed ? '开始安装插件' : '开始移除插件');
      // 先校验同名目录冲突，避免未写入清单前覆盖已有仓库。
      const currentManifest = cloudPlugins(this.db);
      const folder = job.repo.split('/').pop()!.toLowerCase();
      if (
        job.installed &&
        currentManifest.some(
          (item) =>
            item.installed &&
            item.repo.toLowerCase() !== job.repo.toLowerCase() &&
            item.repo.split('/').pop()!.toLowerCase() === folder,
        )
      ) {
        throw new StudioError('COLAB_PLUGIN', '已有插件使用相同目录名。');
      }

      let applied = false;
      let changed = false;
      if (this.isInstanceRunning(binding)) {
        const ssh = await this.connection(binding, session);
        const result = await ssh.run(
          'plugin',
          { comfyDir: binding.comfyDir, repo: job.repo, installed: job.installed },
          record,
        );
        applied = true;
        changed = !!result.changed;
        const env = this.parseEnvironment(result.environment);
        if (env) session.environment = env;
      }

      setCloudPlugin(this.db, job.repo, job.installed);
      session.syncedPluginFingerprint = undefined;

      let restarted = false;
      if (changed) {
        session.restartPending = true;
      }
      if (session.restartPending && this.isInstanceRunning(binding)) {
        // 连续排队多个插件时，等队列里所有插件都装完后再统一重启一次 ComfyUI。
        const hasMorePlugins = session.libraryQueue.some((entry) => entry.job.kind === 'plugin');
        if (hasMorePlugins) {
          record('插件已更新，待其余插件完成后自动重启 ComfyUI');
        } else if (await this.hasActiveComfyTasks(binding)) {
          record('插件已更新，当前有任务运行中，待任务完成后自动重启 ComfyUI');
        } else {
          await this.restartComfyInternal(binding, session, record);
          restarted = true;
          record('ComfyUI 已重启并就绪');
        }
      } else {
        record(
          applied
            ? '实例已满足该插件状态，无需重启 ComfyUI'
            : '共享插件清单已保存，实例运行时自动应用',
        );
      }

      return { applied, restarted, restartPending: session.restartPending };
    } catch (error) {
      record(error instanceof StudioError ? error.message : '插件操作失败。');
      throw error;
    } finally {
      session.currentTask = undefined;
      session.progress = undefined;
    }
  }

  private async runDownloadModelJob(
    binding: CloudBinding,
    session: InstanceSession,
    job: ModelDownloadJob,
  ): Promise<LibraryResult> {
    assert(this.isInstanceRunning(binding), 'CLOUD_NOT_RUNNING', '请先启动仙宫云实例。');
    const model = matchDependency(job, this.downloadCatalog()).entry?.model;
    if (!model) throw new StudioError('CLOUD_LIBRARY', '模型已移出列表，请刷新后重试。');

    session.currentTask = '下载模型';
    session.progress = undefined;
    try {
      const ssh = await this.connection(binding, session);
      const onProgress = (line: string) => {
        session.progress = line;
        this.emitProgressUpdate();
      };
      stageModelsResponseSchema.parse(
        await ssh.run('models', { comfyDir: binding.comfyDir, items: [{ model }] }, onProgress),
      );
      session.readyModelKeys.add(dependencyKey(model));
      return { applied: true };
    } finally {
      session.currentTask = undefined;
      session.progress = undefined;
    }
  }

  /**
   * 任务提交前同步检查并在后台准备仙宫云环境：
   * 1. 若有挂起的 ComfyUI 重启，空闲时先重启、有任务时等待；
   * 2. 自动补齐共享插件清单中缺失的插件（若新安装了插件则按空闲规则重启 ComfyUI）；
   * 3. 核对实例磁盘已有模型（已有直接跳过），仅下载缺失模型；缺失地址时暂停等待补录。
   */
  prepareGeneration(request: XiangongGenerationRequest): XiangongPreparation {
    const binding = this.binding(request.serviceId);
    const session = this.session(binding);
    const previous = session.preparation;

    if (previous?.jobId === request.jobId) {
      if (previous.error) throw previous.error;
      if (!previous.finished) return previous.result;
      if (previous.result.status === 'ready') return previous.result;
      if (previous.missingCatalogDeps?.length) {
        const catalog = this.downloadCatalog();
        const stillMissing = previous.missingCatalogDeps.some(
          (dep) => !matchDependency(dep, catalog).entry,
        );
        if (stillMissing && previous.recheckAt && Date.now() < previous.recheckAt) {
          return previous.result;
        }
      }
    }

    const desired = this.desiredPlugins();
    const fingerprint = this.pluginFingerprint(desired);
    const needsPluginSync = desired.length > 0 && session.syncedPluginFingerprint !== fingerprint;
    const uncachedDeps = request.dependencies.filter(
      (dep) => !session.readyModelKeys.has(dependencyKey(dep)),
    );

    // 既不需要重启、也不需要同步插件、也没有未核对模型时，零 SSH 开销直接放行。
    if (!session.restartPending && !needsPluginSync && uncachedDeps.length === 0) {
      return { status: 'ready' };
    }

    const waiting: XiangongPreparation = {
      status: 'waiting_service',
      detail: '等待当前仙宫云管理任务完成',
    };
    if (previous && !previous.finished) return waiting;
    if (session.busy && !session.draining) return waiting;

    const run: PreparationRun = {
      jobId: request.jobId,
      serviceId: request.serviceId,
      result: { status: 'waiting_service', detail: '正在核对仙宫云插件与模型环境' },
      finished: false,
      active: request.active,
    };
    session.preparation = run;

    const executePreparation = async () => {
      try {
        if (!request.active() || this.disposed) return;
        await this.executeGenerationPreparation(binding, session, request, run);
      } catch (error) {
        if (
          error instanceof StudioError &&
          error.code === 'CLOUD_WORKER' &&
          error.message.includes('远端 ComfyUI 管理任务仍在执行')
        ) {
          run.result = { status: 'waiting_service', detail: '等待实例完成其他管理任务' };
        } else {
          run.error =
            error instanceof StudioError
              ? error
              : new StudioError(
                  'CLOUD_PREPARATION',
                  error instanceof Error ? error.message : '仙宫云任务准备失败。',
                );
        }
      } finally {
        run.finished = true;
        session.currentTask = undefined;
        session.progress = undefined;
        this.emitUpdate();
      }
    };

    session.priorityPreparation = executePreparation;
    if (!session.draining) void this.drainLibraryQueue(binding, session);
    return run.result;
  }

  private async executeGenerationPreparation(
    binding: CloudBinding,
    session: InstanceSession,
    request: XiangongGenerationRequest,
    run: PreparationRun,
  ) {
    const report = (message: string) => {
      run.result = { status: 'waiting_service', detail: message };
      session.progress = message;
      this.emitUpdate();
    };

    session.currentTask = '准备生成环境';

    // 1. 先处理之前插件变更遗留的挂起重启。
    if (session.restartPending) {
      if (await this.hasActiveComfyTasks(binding)) {
        report('插件已变更，等待当前任务完成后自动重启 ComfyUI');
        return;
      }
      await this.restartComfyInternal(binding, session, report);
      if (!request.active() || this.disposed) return;
    }

    const ssh = await this.connection(binding, session);

    // 2. 自动补齐共享插件清单中缺失的插件。
    const desired = this.desiredPlugins();
    const fingerprint = this.pluginFingerprint(desired);
    if (desired.length > 0 && session.syncedPluginFingerprint !== fingerprint) {
      report('正在核对并补齐插件清单');
      const syncResult = await ssh.run(
        'syncPlugins',
        { comfyDir: binding.comfyDir, plugins: desired },
        report,
      );
      const env = this.parseEnvironment(syncResult.environment);
      if (env) session.environment = env;
      session.syncedPluginFingerprint = fingerprint;
      if (syncResult.changed) {
        session.restartPending = true;
        if (await this.hasActiveComfyTasks(binding)) {
          report('新插件已安装，等待当前任务完成后自动重启 ComfyUI');
          return;
        }
        await this.restartComfyInternal(binding, session, report);
      }
      if (!request.active() || this.disposed) return;
    }

    // 3. 核对实例磁盘已有模型，仅下载缺失模型。
    const uncachedDeps = request.dependencies.filter(
      (dep) => !session.readyModelKeys.has(dependencyKey(dep)),
    );
    if (uncachedDeps.length > 0) {
      report('正在核对实例模型文件');
      const checked = checkModelsResponseSchema.parse(
        await ssh.run('checkModels', { comfyDir: binding.comfyDir, dependencies: uncachedDeps }),
      );
      for (const item of checked.existing) {
        session.readyModelKeys.add(
          dependencyKey({
            name: item.name,
            category: (item.category ?? undefined) as ColabModel['category'] | undefined,
          }),
        );
        // 若工作流原依赖未标明分类，也按无分类键记入缓存，避免同工作流再次扫描。
        session.readyModelKeys.add(dependencyKey({ name: item.name }));
      }

      if (checked.missing.length > 0) {
        const catalog = this.downloadCatalog();
        const modelsToDownload = new Map<string, ColabModel>();
        const unregistered: ModelDependency[] = [];
        for (const item of checked.missing) {
          const dep: ModelDependency = {
            name: item.name,
            category: (item.category ?? undefined) as ColabModel['category'] | undefined,
          };
          const match = matchDependency(dep, catalog);
          if (match.entry) {
            modelsToDownload.set(dependencyKey(match.entry.model), match.entry.model);
          } else if (match.ambiguous) {
            throw new StudioError(
              'CLOUD_MODEL_CATEGORY',
              `模型列表中有多个 ${dep.name}，请在工作流指定分类后重新提交。`,
            );
          } else {
            unregistered.push(dep);
          }
        }

        if (unregistered.length > 0) {
          const labels = unregistered.map(
            (dep) => (dep.category ? `${dep.category}/` : '') + dep.name,
          );
          run.missingCatalogDeps = unregistered;
          run.recheckAt = Date.now() + 15_000;
          run.result = {
            status: 'waiting_service',
            detail: `待补录模型 · ${labels.join('、')}（在工作流或 ComfyUI 的模型源中补录地址后自动继续）`,
          };
          return;
        }

        const list = [...modelsToDownload.values()];
        await this.downloadRequiredModels(binding, session, list, ssh, report);
      }
    }

    if (!request.active() || this.disposed) return;
    run.result = { status: 'ready' };
  }

  private async downloadRequiredModels(
    binding: CloudBinding,
    session: InstanceSession,
    models: ColabModel[],
    ssh: XiangongSshConnection,
    onProgress: (line: string) => void,
  ) {
    // 接管队列中同名的手动下载请求，避免重复拉取同一个模型文件。
    const keys = new Set(models.map(dependencyKey));
    const claimed = session.libraryQueue.filter(
      ({ job }) => job.kind === 'downloadModel' && keys.has(dependencyKey(job)),
    );
    session.libraryQueue = session.libraryQueue.filter((entry) => !claimed.includes(entry));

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
      session.libraryJobs.set(dependencyKey(model), job);
      return job;
    });
    this.emitUpdate();

    try {
      onProgress(`准备模型 0/${models.length}`);
      stageModelsResponseSchema.parse(
        await ssh.run(
          'models',
          { comfyDir: binding.comfyDir, items: models.map((model) => ({ model })) },
          onProgress,
        ),
      );
      for (const model of models) {
        session.readyModelKeys.add(dependencyKey(model));
        session.readyModelKeys.add(dependencyKey({ name: model.name }));
      }
      for (const job of jobs) job.status = 'done';
      for (const entry of claimed) entry.finish({ applied: true });
    } catch (error) {
      for (const job of jobs) {
        job.status = 'failed';
        job.error = error instanceof Error ? error.message : '任务模型准备失败。';
      }
      for (const entry of claimed) entry.fail(error);
      throw error;
    } finally {
      this.emitUpdate();
    }
  }

  /**
   * 前一个任务已在仙宫云执行时，后台预取同一实例下一个排队任务缺失的模型。
   * 预取仅下载模型、绝不重启 ComfyUI，失败也不影响当前任务状态。
   */
  prefetchModels(serviceId: string, jobId: string, dependencies: ModelDependency[]) {
    let binding: CloudBinding;
    try {
      binding = this.binding(serviceId);
    } catch {
      return;
    }
    if (!this.isInstanceRunning(binding) || !dependencies.length) return;
    const session = this.session(binding);
    if (session.prefetchRunning || session.prefetchJobId === jobId) return;
    const uncached = dependencies.filter((dep) => !session.readyModelKeys.has(dependencyKey(dep)));
    if (!uncached.length) return;

    session.prefetchRunning = true;
    session.prefetchJobId = jobId;
    void (async () => {
      try {
        const ssh = await this.connection(binding, session);
        const checked = checkModelsResponseSchema.parse(
          await ssh.run('checkModels', { comfyDir: binding.comfyDir, dependencies: uncached }),
        );
        for (const item of checked.existing) {
          session.readyModelKeys.add(
            dependencyKey({
              name: item.name,
              category: (item.category ?? undefined) as ColabModel['category'] | undefined,
            }),
          );
          session.readyModelKeys.add(dependencyKey({ name: item.name }));
        }
        const catalog = this.downloadCatalog();
        const models: ColabModel[] = [];
        const seen = new Set<string>();
        for (const item of checked.missing) {
          const dep: ModelDependency = {
            name: item.name,
            category: (item.category ?? undefined) as ColabModel['category'] | undefined,
          };
          const match = matchDependency(dep, catalog);
          if (!match.entry) continue;
          const key = dependencyKey(match.entry.model);
          const existingJob = session.libraryJobs.get(key);
          if (seen.has(key) || existingJob?.status === 'running') continue;
          seen.add(key);
          models.push(match.entry.model);
        }
        if (models.length && !this.disposed) {
          await this.downloadRequiredModels(binding, session, models, ssh, (line) => {
            session.progress = line;
            this.emitUpdate();
          });
        }
      } catch {
        // 预取失败留到轮到该任务正式准备时再报告。
      } finally {
        session.prefetchRunning = false;
        this.emitUpdate();
      }
    })();
  }

  dispose() {
    this.disposed = true;
    for (const session of this.sessions.values()) {
      session.ssh?.close();
    }
    this.sessions.clear();
  }
}
