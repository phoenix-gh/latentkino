/**
 * 图片 API 接口的并发槽位管理：按「提供商 + 模型」独立计数，
 * 供 GenerationService（封面、分镜图、关键帧等 Job）与 ImageCreationService（独立图片创作）共享，
 * 防止两条入口同时向同一接口超发请求。
 */
export class ImageApiConcurrencyTracker {
  private buckets = new Map<string, Set<string>>();
  private taskBuckets = new Map<string, string>();
  private listeners = new Set<(bucketKey: string) => void>();

  /** 某任务是否已占用一个执行槽位。 */
  isActive(taskId: string): boolean {
    return this.taskBuckets.has(taskId);
  }

  /** 指定接口当前正在执行的任务数。 */
  activeCount(bucketKey: string): number {
    return this.buckets.get(bucketKey)?.size ?? 0;
  }

  /**
   * 尝试为 taskId 在 bucketKey 申请一个槽位。
   * 同一任务不会重复占位；当前并发达到 limit 时返回 false。
   */
  tryAcquire(bucketKey: string, taskId: string, limit: number): boolean {
    if (this.taskBuckets.has(taskId)) return false;
    const effectiveLimit = Math.max(1, Math.floor(limit));
    let active = this.buckets.get(bucketKey);
    if ((active?.size ?? 0) >= effectiveLimit) return false;
    if (!active) {
      active = new Set<string>();
      this.buckets.set(bucketKey, active);
    }
    active.add(taskId);
    this.taskBuckets.set(taskId, bucketKey);
    return true;
  }

  /** 释放槽位并通知等待该接口的调度方，立即补位下一个排队任务。 */
  release(taskId: string): void {
    const bucketKey = this.taskBuckets.get(taskId);
    if (!bucketKey) return;
    this.taskBuckets.delete(taskId);
    const active = this.buckets.get(bucketKey);
    if (active) {
      active.delete(taskId);
      if (active.size === 0) this.buckets.delete(bucketKey);
    }
    for (const listener of this.listeners) {
      try {
        listener(bucketKey);
      } catch {
        // 单个监听异常不影响其余等待方释放后继续调度。
      }
    }
  }

  onRelease(listener: (bucketKey: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
