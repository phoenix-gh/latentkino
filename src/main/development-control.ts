type DevelopmentMessage = {
  type: 'mk-studio:development';
  action: 'close-result' | 'restart' | 'ready' | 'failed';
  requestId?: string;
  accepted?: boolean;
  userDataPath?: string;
  dbPath?: string;
  message?: string;
};

type DevelopmentTransport = {
  on(event: 'message', listener: (message: unknown) => void): unknown;
  off(event: 'message', listener: (message: unknown) => void): unknown;
  connected?: boolean;
  send?: (message: DevelopmentMessage, callback?: (error: Error | null) => void) => unknown;
};

/** 仅受管开发进程接受父进程的正常关闭请求，不把终止信号当作丢弃草稿的许可。 */
export function createDevelopmentControl({
  enabled,
  transport,
  requestClose,
}: {
  enabled: boolean;
  transport: DevelopmentTransport;
  requestClose: () => Promise<boolean>;
}) {
  const active = enabled && typeof transport.send === 'function';
  const handledRequests = new Set<string>();

  function send(message: DevelopmentMessage): boolean {
    if (!active || transport.connected === false) return false;
    try {
      transport.send?.(message);
      return true;
    } catch {
      return false;
    }
  }

  async function receive(message: unknown) {
    if (!message || typeof message !== 'object') return;
    const request = message as Record<string, unknown>;
    if (
      request.type !== 'mk-studio:development' ||
      request.action !== 'close' ||
      typeof request.requestId !== 'string' ||
      !request.requestId ||
      handledRequests.has(request.requestId)
    )
      return;
    handledRequests.add(request.requestId);
    let accepted = false;
    try {
      accepted = await requestClose();
    } catch {
      // 关闭检查失败时保留原进程，不能让开发工具绕过未保存保护。
    }
    send({
      type: 'mk-studio:development',
      action: 'close-result',
      requestId: request.requestId,
      accepted,
    });
  }

  if (active) transport.on('message', receive);

  return {
    reportReady(paths: { userDataPath: string; dbPath: string }) {
      send({ type: 'mk-studio:development', action: 'ready', ...paths });
    },
    async requestRestart(): Promise<boolean> {
      if (!active || transport.connected === false) return false;
      return new Promise((resolve) => {
        try {
          // Node 的 IPC 断连可异步报错；发送返回 false 也可能仅表示背压，不能代替回调。
          transport.send?.({ type: 'mk-studio:development', action: 'restart' }, (error) =>
            resolve(!error),
          );
        } catch {
          resolve(false);
        }
      });
    },
    reportFailure(message: string) {
      send({ type: 'mk-studio:development', action: 'failed', message });
    },
    dispose() {
      if (active) transport.off('message', receive);
    },
  };
}
