import type { Entity } from '../../shared/domain';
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
