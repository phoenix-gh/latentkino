/**
 * Node 自带 fetch（undici）默认 300 秒等不到响应头就断开，模型配置的更长超时因此失效。
 * runner 启动时安装的全局调度器关闭这两个默认超时，请求只按各自的取消信号结束。
 * 测试用 0.5 秒的调度器代替 300 秒的默认值（undici 计时精度约 1 秒），避免真的等待 5 分钟。
 */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Agent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';
import { installRequestDispatcher } from '../../src/runner/request-dispatcher';

let previous: Dispatcher;
let server: Server;
let url: string;

beforeEach(async () => {
  previous = getGlobalDispatcher();
  // 2.5 秒后才返回响应头，模拟模型长时间生成后才响应的非流式请求。
  server = createServer((_request, response) => {
    setTimeout(() => response.end('done'), 2500);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('测试服务未监听端口');
  url = `http://127.0.0.1:${address.port}/`;
});

afterEach(async () => {
  setGlobalDispatcher(previous);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('全局调度器的等待响应头超时会让 fetch 提前断开', async () => {
  setGlobalDispatcher(new Agent({ headersTimeout: 500 }));
  await expect(fetch(url, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({
    cause: { code: 'UND_ERR_HEADERS_TIMEOUT' },
  });
});

test('安装请求调度器后，fetch 等到服务返回，不受默认超时限制', async () => {
  setGlobalDispatcher(new Agent({ headersTimeout: 500 }));
  installRequestDispatcher();
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  expect(await response.text()).toBe('done');
});

test('安装请求调度器后，请求仍按自己的取消信号按时结束', async () => {
  installRequestDispatcher();
  const started = Date.now();
  await expect(fetch(url, { signal: AbortSignal.timeout(200) })).rejects.toMatchObject({
    name: 'TimeoutError',
  });
  expect(Date.now() - started).toBeLessThan(1500);
});
