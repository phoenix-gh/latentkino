/** HTML 加载完成不代表工作台已挂载；每次页面导航独立等待真实的就绪通知。 */
export function createWorkspaceReadiness({
  timeoutMs,
  onTimeout,
}: {
  timeoutMs: number;
  onTimeout: () => void;
}) {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function complete() {
    clearTimeout(timeout);
    timeout = undefined;
  }

  return {
    start() {
      complete();
      timeout = setTimeout(() => {
        timeout = undefined;
        onTimeout();
      }, timeoutMs);
    },
    complete,
    dispose: complete,
  };
}
