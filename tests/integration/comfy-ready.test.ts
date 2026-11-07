/**
 * 云实例就绪检查只需确认 ComfyUI 已在应答，用轻量的 /system_stats；
 * 完整节点列表 /object_info 可能有几 MB，慢网络下会超时，导致任务一直“等待服务”。
 */
import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { ComfyClient } from '../../src/features/jobs/comfy-client';

async function withComfy(statsStatus: number, run: (baseUrl: string) => Promise<void>) {
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/system_stats') {
      response.statusCode = statsStatus;
      return void response.end(JSON.stringify({ system: { os: 'posix' }, devices: [] }));
    }
    // 节点列表故意失败：就绪检查不应依赖它。
    response.statusCode = 500;
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as any).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const client = (baseUrl: string) =>
  new ComfyClient({ id: 's', name: 's', baseUrl, headers: [], enabled: true } as any);

test('就绪检查只请求 /system_stats，不拉取完整节点列表', () =>
  withComfy(200, async (baseUrl) => {
    await expect(client(baseUrl).ping()).resolves.toBeUndefined();
  }));

test('/system_stats 不可用时就绪检查失败', () =>
  withComfy(503, async (baseUrl) => {
    await expect(client(baseUrl).ping()).rejects.toMatchObject({ code: 'COMFY_HTTP_ERROR' });
  }));
