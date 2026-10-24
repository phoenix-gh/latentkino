import { utilityProcess } from 'electron';
import { join } from 'node:path';
export function createRunnerHost(
  init: { dbPath: string; mediaRoot: string; key: string; toolsDir?: string },
  notify: (event: unknown) => void,
) {
  const child = utilityProcess.fork(join(__dirname, 'runner.cjs'), [], {
    serviceName: 'MK Video Studio Tasks',
    stdio: 'pipe',
  });
  const pending = new Map<
    number,
    { resolve: (value: any) => void; timer: ReturnType<typeof setTimeout> }
  >();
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
    const call = pending.get(message.id);
    if (call) {
      clearTimeout(call.timer);
      pending.delete(message.id);
      call.resolve(message.result);
    }
  });
  child.on('spawn', () => child.postMessage({ type: 'init', ...init }));
  child.on('exit', () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.resolve({
        ok: false,
        error: { code: 'RUNNER_EXITED', message: '后台进程已退出，请重新打开应用。' },
      });
    }
    pending.clear();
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
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({
            ok: false,
            error: { code: 'REQUEST_TIMEOUT', message: '操作超时，请查看任务状态，勿重复提交。' },
          });
        }, 180000);
        pending.set(id, { resolve, timer });
        child.postMessage({ id, method, input });
      });
    },
    close() {
      child.kill();
    },
  };
}
