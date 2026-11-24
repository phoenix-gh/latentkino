import { createServer } from 'node:http';
import { expect, test } from 'vitest';
import { createRouter } from '../../src/runner/router';
import { withContinuousFixture } from '../helpers/continuous-fixture';

test('显式同步才访问服务节点定义，离线读取缓存且不跨地址复用', async () =>
  withContinuousFixture(async (fixture) => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      if (request.url !== '/object_info') response.statusCode = 404;
      response.end(
        JSON.stringify({
          Custom: { input: { required: { name: ['STRING'] } }, output_node: true },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('测试服务端口无效');
      const { routes } = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 5), () => {});
      const service = routes.settings.saveComfyService({
        name: '节点定义测试',
        baseUrl: 'http://127.0.0.1:' + address.port,
        enabled: true,
        headers: [],
      });
      const serviceId = service.id;
      expect(await routes.workflows.nodeDefinitions({ serviceId })).toEqual({});
      expect(requests).toBe(0);
      const refreshed = await routes.workflows.nodeDefinitions({ serviceId, refresh: true });
      expect(refreshed.Custom).toMatchObject({
        required: ['name'],
        output: true,
        widgets: [{ name: 'name', kind: 'STRING' }],
      });
      expect(await routes.workflows.nodeDefinitions({ serviceId })).toEqual(refreshed);
      routes.settings.saveComfyService({ ...service, baseUrl: service.baseUrl + '/another' });
      expect(await routes.workflows.nodeDefinitions({ serviceId })).toEqual({});
      expect(requests).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
