import type { Entity } from '../../shared/domain';
import type { CloudPluginEntry, ModelDownloadJob, PluginJob } from '../../shared/colab-library';

export interface CloudAccount extends Entity {
  provider: 'xiangong';
  name: string;
  hasToken: boolean;
}
export interface CloudBinding {
  provider: 'xiangong';
  accountId: string;
  instanceId: string;
  autoShutdown: boolean;
  /** 可选手动指定的 ComfyUI 根目录；留空时通过 SSH 从运行中的 ComfyUI 进程自动探测。 */
  comfyDir?: string;
}
export interface CloudInstance {
  id: string;
  name: string;
  status: string;
  gpuModel?: string;
  webUrl?: string;
  gpuCount?: number;
  pricePerHour?: number;
  storagePricePerHour?: number;
  gpuReleased?: boolean;
  /** 仅标记平台是否返回了可用的 SSH 入口；主机、端口与密码不进入前端或数据库。 */
  sshAvailable?: boolean;
}
/** 仅在 runner 内存中使用的仙宫云 SSH 连接凭据，严禁持久化或返回给渲染进程。 */
export interface XiangongSshConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
}
export interface XiangongEnvironmentInfo {
  comfyDir: string;
  pythonPath: string;
  modelsDir: string;
  customNodesDir: string;
  /** 实际扫描到的 custom_nodes 目录及已识别的 GitHub 仓库（小写归一化）。 */
  installedRepos: string[];
  installedFolders: string[];
  comfyRunning: boolean;
  checkedAt: string;
}
export interface XiangongComfyState {
  serviceId: string;
  instanceId: string;
  plugins: CloudPluginEntry[];
  environment?: XiangongEnvironmentInfo;
  pluginJobs: PluginJob[];
  modelJobs: ModelDownloadJob[];
  queuedJobIds: string[];
  task?: string;
  progress?: string;
  downloadingModel?: string;
  preparingGeneration: boolean;
  /** 插件变更后若 ComfyUI 仍有任务在跑，延迟到空闲时自动重启。 */
  restartPending: boolean;
  restartingComfy: boolean;
  error?: string;
}
export interface CloudRuntime extends Entity {
  cancellingTasks?: boolean;
  accountId: string;
  instanceId: string;
  instance?: CloudInstance;
  checkedAt?: string;
  error?: string;
  shutdownRequested?: boolean;
  shutdownRequestId?: string;
  bootRetry?: {
    id: string;
    serviceId: string;
    attempts: number;
    status: 'attempting' | 'waiting' | 'cancelled' | 'stopped' | 'accepted';
    nextAttemptAt?: string;
    /**
     * 用户取消或开机出错而结束的时间。早于这个时间开始等待的任务随之失败；
     * 之后新提交的任务会重新自动开机。应用重启造成的停止不记录，等待中的任务继续开机。
     */
    endedAt?: string;
  };
  operation?: { kind: 'boot' | 'shutdown' | 'release'; at: string; uncertain: boolean };
  events: { at: string; message: string }[];
}
export interface CloudHealth extends Entity {
  serviceId: string;
  ready: boolean;
  checkedAt: string;
  message: string;
}
export const cloudKey = (binding: Pick<CloudBinding, 'accountId' | 'instanceId'>) =>
  `cloud-state:xiangong:${binding.instanceId}`;
export const INSTANCE_STATUS: Record<string, string> = {
  running: '运行中',
  booting: '开机中',
  shutdown: '已关机',
  shutting_down: '关机中',
  deploying: '部署中',
  freeze: '已冻结',
  freezing: '冻结中',
  destroying: '销毁中',
  destroyed: '已销毁',
  saving_image: '保存镜像中',
  replacing_image: '更换镜像中',
};

export const isBootRetryActive = (state: CloudRuntime | undefined) =>
  state?.bootRetry?.status === 'attempting' || state?.bootRetry?.status === 'waiting';
