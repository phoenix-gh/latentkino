import { utilityProcess } from 'electron';
import { join } from 'node:path';
import { RUNNER_UNRESPONSIVE_MS, createPendingRequests } from './runner-requests';
export function createRunnerHost(
  init: { dbPath: string; mediaRoot: string; key: string; toolsDir?: string },
  notify: (event: unknown) => void,
) {
  const child = utilityProcess.fork(join(__dirname, 'runner.cjs'), [], {
    serviceName: 'MK Video Studio Tasks',
    stdio: 'pipe',
  });
  const pending = createPendingRequests({
    unresponsiveMs: RUNNER_UNRESPONSIVE_MS,
    timeoutResult: () => ({
      ok: false,
      error: { code: 'REQUEST_TIMEOUT', message: '后台进程无响应，请查看任务状态，勿重复提交。' },
    }),
  });
  let sequence = 0;
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('任务进程启动超时。')), 15000);
    child.on('message', (message: any) => {
      if (message.type === 'ready') {
        clearTimeout(timer);
        resolve();
      }
      if (message.type === 'fatal') {
        clearTimeout(timer);
        reject(new Error(message.message));
      }
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('任务进程已退出。'));
    });
  });
  child.on('message', (message: any) => {
    if (message.type === 'event') {
      notify(message.event);
      return;
    }
    if (message.type === 'working') {
      pending.touch(message.id);
      return;
    }
    pending.settle(message.id, message.result);
  });
  child.on('spawn', () => child.postMessage({ type: 'init', ...init }));
  child.on('exit', () => {
    pending.failAll({
      ok: false,
      error: { code: 'RUNNER_EXITED', message: '后台进程已退出，请重新打开应用。' },
    });
  });
  child.stderr?.on('data', (chunk) => {
    const line = String(chunk);
    if (!line.includes('ExperimentalWarning')) console.error(line.slice(0, 2000));
  });
  return {
    ready,
    async request(method: string, input?: unknown) {
      await ready;
      const id = ++sequence;
      return new Promise<any>((resolve) => {
        pending.start(id, resolve);
        child.postMessage({ id, method, input });
      });
    },
    whenIdle: () => pending.whenIdle(),
    close() {
      child.kill();
    },
  };
}
