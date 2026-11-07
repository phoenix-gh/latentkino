import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDatabase } from './storage/database';
import { createRouter } from './runner/router';
import { isAllowedMethod } from './shared/api';
import { StudioError } from './shared/domain';
import { RUNNER_HEARTBEAT_MS } from './main/runner-requests';
import { installRequestDispatcher } from './runner/request-dispatcher';
// 在任何服务发出请求之前关闭 fetch 的 300 秒默认超时，请求只按各自配置的超时结束。
installRequestDispatcher();
const port = (process as any).parentPort;
let app: ReturnType<typeof createRouter>;
port.on('message', async ({ data }: any) => {
  if (data.type === 'init') {
    try {
      if (data.toolsDir) process.env.MK_STUDIO_TOOLS_DIR = data.toolsDir;
      app = createRouter(
        openDatabase(data.dbPath),
        data.mediaRoot,
        Buffer.from(data.key, 'hex'),
        (event) => port.postMessage({ type: 'event', event }),
        dirname(data.dbPath),
      );
      try {
        appendFileSync(
          join(dirname(data.dbPath), 'startup.log'),
          JSON.stringify({
            time: new Date().toISOString(),
            event: 'runner-database-opened',
            pid: process.pid,
            dbPath: data.dbPath,
          }) + '\n',
        );
      } catch {}
      app.start();
      port.postMessage({ type: 'ready' });
    } catch (error) {
      port.postMessage({ type: 'fatal', message: '本地数据初始化失败：' + String(error) });
    }
    return;
  }
  const { id, method, input } = data;
  // 处理期间定时报告“处理中”，主进程据此区分长时间操作与无响应（见 main/runner-requests）。
  const heartbeat = setInterval(
    () => port.postMessage({ type: 'working', id }),
    RUNNER_HEARTBEAT_MS,
  );
  try {
    let value;
    if (method === '_shutdown') {
      app.dispose();
      value = true;
    } else if (method === '_files.resolve') value = app.resolveFile(input.id);
    else {
      if (!isAllowedMethod(method)) throw new StudioError('INVALID_COMMAND', '不支持的操作。');
      const [g, m] = method.split('.');
      value = await (app.routes as any)[g][m](input);
    }
    port.postMessage({ id, result: { ok: true, value } });
  } catch (error) {
    const e = error as any;
    port.postMessage({
      id,
      result: {
        ok: false,
        error: {
          code: e.code ?? 'OPERATION_FAILED',
          message:
            e instanceof StudioError
              ? e.message
              : e.name === 'ZodError'
                ? '输入内容不完整或格式无效。'
                : '操作未完成，请检查配置或输入。',
        },
      },
    });
  } finally {
    clearInterval(heartbeat);
  }
});
