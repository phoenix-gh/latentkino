import type { Entity } from './domain';

export type CloudSessionProvider = 'xiangong' | 'colab';
export type CloudPriceUnit = 'CNY' | 'credits';

/** 云 GPU 单次开机到关机的运行会话记录。 */
export interface CloudSession extends Entity {
  provider: CloudSessionProvider;
  /** 仙宫云按实例键 cloudKey(binding)，Colab 固定为 colab。 */
  targetKey: string;
  /** 实例 ID 或 Colab 运行时 ID。 */
  instanceId?: string;
  /** 关联的 ComfyUI 服务 ID（用于统计该实例执行的任务）。 */
  serviceId?: string;
  /** 机型或实例名称摘要，便于历史记录辨认。 */
  label?: string;
  startedAt: string;
  endedAt?: string;
  /** 每小时单价（仙宫云为元/小时，Colab 为积分/小时）。 */
  unitPricePerHour?: number;
  priceUnit?: CloudPriceUnit;
  /** 关机后固化的运行时长（毫秒）。 */
  durationMs?: number;
  /** 关机后固化的估算消耗。 */
  estimatedCost?: number;
  /** 关机后固化的完成视频数量。 */
  completedVideos?: number;
  /** 关机后固化的完成视频总秒数。 */
  totalVideoSeconds?: number;
}

/** 返回给界面的云 GPU 会话统计摘要（运行中为实时值，已结束为固化值）。 */
export interface CloudSessionSummary {
  id: string;
  provider: CloudSessionProvider;
  targetKey: string;
  instanceId?: string;
  label?: string;
  startedAt: string;
  endedAt?: string;
  active: boolean;
  durationMs: number;
  unitPricePerHour?: number;
  priceUnit?: CloudPriceUnit;
  estimatedCost?: number;
  completedVideos: number;
  totalVideoSeconds: number;
}

/** 按小时单价与运行时长估算本次开机消耗的价值。 */
export function computeSessionCost(
  durationMs: number,
  unitPricePerHour?: number,
): number | undefined {
  if (
    unitPricePerHour === undefined ||
    !Number.isFinite(unitPricePerHour) ||
    unitPricePerHour < 0
  ) {
    return undefined;
  }
  const safeDurationMs = Math.max(0, durationMs);
  const hours = safeDurationMs / 3_600_000;
  return Math.round(hours * unitPricePerHour * 10000) / 10000;
}

/** 将运行时长（毫秒）格式化为紧凑的中文时长文本。 */
export function formatSessionDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  }
  return `${seconds} 秒`;
}

/** 格式化单次开机消耗的价值（人民币或积分）。 */
export function formatSessionCost(cost: number, unit?: CloudPriceUnit): string {
  const formatted = cost.toFixed(2);
  if (unit === 'credits') {
    return `${formatted} 积分`;
  }
  return `¥${formatted}`;
}

/** 格式化合计视频时长（秒）。 */
export function formatVideoSeconds(seconds: number): string {
  const safeSeconds = Math.max(0, seconds);
  const rounded = Math.round(safeSeconds * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded} 秒` : `${rounded.toFixed(1)} 秒`;
}
