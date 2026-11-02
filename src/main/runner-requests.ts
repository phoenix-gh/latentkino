/**
 * 主进程等待后台进程结果的请求表。
 *
 * 超时只用来发现后台进程无响应，不限制操作本身的时长：后台处理请求期间定时发送
 * “处理中”，每收到一次就重新计时。模型请求的时长由模型超时与“取消编写”控制。
 */

/** 后台进程报告“处理中”的间隔，必须明显短于无响应判定时间。 */
export const RUNNER_HEARTBEAT_MS = 30000;
/** 超过这段时间没有任何消息，判定后台进程无响应。 */
export const RUNNER_UNRESPONSIVE_MS = 180000;

type Resolve = (value: unknown) => void;

export function createPendingRequests(options: {
  unresponsiveMs: number;
  timeoutResult: () => unknown;
}) {
  const pending = new Map<number, { resolve: Resolve; timer: ReturnType<typeof setTimeout> }>();
  const idleWaiters = new Set<() => void>();

  /** 请求全部结束后通知等待者；开发时替换后台进程要等这一刻，避免打断进行中的操作。 */
  function notifyIdle() {
    if (pending.size) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function schedule(id: number) {
    return setTimeout(() => {
      const call = pending.get(id);
      if (!call) return;
      pending.delete(id);
      call.resolve(options.timeoutResult());
      notifyIdle();
    }, options.unresponsiveMs);
  }

  return {
    start(id: number, resolve: Resolve) {
      pending.set(id, { resolve, timer: schedule(id) });
    },
    /** 后台报告仍在处理：重新开始无响应计时。已结束或已超时的请求忽略。 */
    touch(id: number) {
      const call = pending.get(id);
      if (!call) return;
      clearTimeout(call.timer);
      call.timer = schedule(id);
    },
    /** 交付结果；已超时的请求不再交付，界面已按超时处理。 */
    settle(id: number, result: unknown) {
      const call = pending.get(id);
      if (!call) return;
      clearTimeout(call.timer);
      pending.delete(id);
      call.resolve(result);
      notifyIdle();
    },
    failAll(result: unknown) {
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.resolve(result);
      }
      pending.clear();
      notifyIdle();
    },
    /** 当前没有进行中的请求时立即完成，否则等最后一个请求结束。 */
    whenIdle(): Promise<void> {
      if (!pending.size) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.add(resolve));
    },
  };
}
