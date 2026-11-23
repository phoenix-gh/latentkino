import { expect, test } from 'vitest';
import { Client, Server, utils } from 'ssh2';
import { createServer as httpServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { ColabSsh } from '../../src/features/cloud/colab-ssh';

test('本地 HTTP 经真实 SSH 转发到 ComfyUI，健康检查和素材读取共用隧道', async () => {
  const upstream = httpServer((request, response) => {
    if (request.url === '/system_stats') response.end(JSON.stringify({ system: { os: 'posix' } }));
    else response.end('video-fixture');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const endpoint = upstream.address();
  if (!endpoint || typeof endpoint === 'string') throw Error('fixture');
  const server = new Server(
    { hostKeys: [utils.generateKeyPairSync('ed25519').private] },
    (session) => {
      session.on('authentication', (auth) => auth.accept());
      session.on('tcpip', (accept, reject, info) => {
        if (info.destIP !== '127.0.0.1' || info.destPort !== 8188) {
          reject();
          return;
        }
        const channel = accept();
        const local = connect(endpoint.port, '127.0.0.1');
        channel.on('close', () => local.destroy());
        local.on('error', () => channel.destroy());
        channel.pipe(local).pipe(channel);
      });
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('SSH 测试端口未就绪');
  const client = new Client();
  try {
    const ready = once(client, 'ready');
    client.connect({ host: '127.0.0.1', port: address.port, username: 'test' });
    await ready;
    const ssh = new ColabSsh(client);
    try {
      const reservedPorts = new Set([8188]);
      const url = await ssh.tunnel(8188, reservedPorts);
      const port = Number(new URL(url).port);
      expect(port).not.toBe(8188);
      expect(await ssh.tunnel(port, reservedPorts)).toBe(url);
      const video = await fetch(url + '/view', { headers: { Connection: 'close' } });
      expect(await video.text()).toBe('video-fixture');
      await expect(ssh.tunnel(port, reservedPorts, endpoint.port)).rejects.toThrow('无法使用端口');
      await expect(ssh.tunnel(port, reservedPorts, 8188)).rejects.toThrow('预留');
      expect(await ssh.tunnel(port, reservedPorts)).toBe(url);
      // 原端口被登记为本机服务，另一个候选端口正由上游监听，两者都要避开。
      reservedPorts.add(port);
      const replacement = await ssh.tunnel(endpoint.port, reservedPorts);
      expect([8188, port, endpoint.port]).not.toContain(Number(new URL(replacement).port));
      expect(await (await fetch(replacement + '/view')).text()).toBe('video-fixture');
      reservedPorts.delete(port);
      expect(await ssh.tunnel(undefined, reservedPorts, port)).toBe(url);
    } finally {
      ssh.close();
    }
  } finally {
    client.end();
    server.close();
    upstream.closeAllConnections();
    upstream.close();
  }
});
