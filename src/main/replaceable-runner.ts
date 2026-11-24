/**
 * 可在开发时替换的后台任务进程。
 *
 * 只改了后台任务代码（service、提示词模板等）时，开发管理器请求在原窗口里换上新进程，
 * 界面和未保存的编辑都不受影响。替换分两步：
 * 1. 等旧进程空闲：这期间新请求照常交给旧进程，界面不会被耗时长的请求卡住；
 * 2. 空闲的那一刻开始切换：新请求短暂排队，正常关闭旧进程以释放数据库，
 *    启动新进程后再把排队的请求交给它。
 */

export type RunnerProcess = {
  ready: Promise<void>;
  request(method: string, input?: unknown): Promise<any>;
  whenIdle(): Promise<void>;
  close(): void;
};

/** 旧进程关闭数据库最多等这么久，超时后直接结束它，与应用退出时的处理一致。 */
const SHUTDOWN_TIMEOUT_MS = 1500;

export function createReplaceableRunner(
  create: () => RunnerProcess,
  options: { shutdownTimeoutMs?: number } = {},
) {
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  let current = create();
  /** 多次替换依次执行，保证最后加载的是最新构建。 */
  let replacements: Promise<void> = Promise.resolve();
  /** 正在切换进程时存在；只有这段时间新请求需要排队。 */
  let switching: Promise<void> | undefined;
  let exiting = false;

  async function shutdown(runner: RunnerProcess) {
    await Promise.race([
      runner.request('_shutdown').catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, shutdownTimeoutMs)),
    ]);
    runner.close();
  }

  async function switchProcess(previous: RunnerProcess) {
    // 空闲通知到达前可能又有请求进入旧进程，排队开始后再等它们结束。
    await previous.whenIdle();
    await shutdown(previous);
    current = create();
    await current.ready;
  }

  async function replaceWhenIdle() {
    const previous = current;
    await previous.whenIdle();
    if (exiting) return;
    const switched = switchProcess(previous);
    switching = switched;
    try {
      await switched;
    } finally {
      if (switching === switched) switching = undefined;
    }
  }

  return {
    get ready() {
      return current.ready;
    },
    async request(method: string, input?: unknown) {
      while (switching) await switching.catch(() => {});
      return current.request(method, input);
    },
    replace(): Promise<void> {
      const next = replacements.catch(() => {}).then(replaceWhenIdle);
      replacements = next;
      return next;
    },
    async shutdown() {
      // 先让仍在响应心跳的后台完成磁盘回收，再启动关闭数据库的短超时。
      exiting = true;
      if (switching) await switching.catch(() => {});
      const runner = current;
      try {
        await runner.request('_editing.releaseWorkspaceDrafts');
      } finally {
        await shutdown(runner);
      }
    },
  };
}
