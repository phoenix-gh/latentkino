/** Colab 的 SSH 字节流通过带运行时凭据的 WebSocket 传输；服务端地址来自 Google 的运行时查询。 */
import { Client, utils, type ClientChannel } from 'ssh2';
import WebSocket, { createWebSocketStream } from 'ws';
import { createServer, type Server } from 'node:net';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { StudioError } from '../../shared/domain';
import { defaultColabTunnelPort } from '../../shared/colab-tunnel';
import worker from './colab-worker.py?raw';

export async function connectColabSsh(info: { url: string; token: string }) {
  const endpoint = new URL(info.url);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password)
    throw new StudioError('COLAB_SSH', 'Google 返回了无效的运行时地址。');
  const key = utils.generateKeyPairSync('ed25519');
  const url = new URL('/colab/ssh', endpoint);
  url.protocol = 'wss:';
  url.searchParams.set('colab-runtime-proxy-token', info.token);
  url.searchParams.append('colab-client-agent', 'mk-video-studio');
  url.searchParams.append('colab-client-agent', 'ssh-mode-proxy');
  const websocket = new WebSocket(url, {
    headers: { 'X-Colab-Ssh-Pubkey': key.public, 'X-Colab-Client-Agent': 'mk-video-studio' },
    handshakeTimeout: 20000,
  });
  const client = new Client();
  // 握手失败或清理连接时 ssh2/ws 可能连续触发多次 error 事件；保留兜底监听防止 runner 未捕获异常退出。
  const swallowError = () => {};
  client.on('error', swallowError);
  websocket.on('error', swallowError);
  try {
    await once(websocket, 'open');
    const stream = createWebSocketStream(websocket);
    stream.on('error', swallowError);
    const ready = once(client, 'ready');
    client.connect({
      username: 'root',
      privateKey: key.private,
      sock: stream,
      readyTimeout: 20000,
      keepaliveInterval: 15000,
    });
    await ready;
    return new ColabSsh(client);
  } catch (error) {
    client.destroy();
    websocket.terminate();
    const status =
      error instanceof Error
        ? /Unexpected server response: (\d{3})/.exec(error.message)?.[1]
        : undefined;
    throw new StudioError(
      'COLAB_SSH',
      '无法建立 Colab SSH 连接' +
        (status ? '（HTTP ' + status + '）' : '') +
        '，请确认当前运行时支持 SSH。',
    );
  }
}

export class ColabSsh {
  private server?: Server;
  alive = true;
  progress?: string;
  onProgress?: (message: string) => void;
  constructor(private client: Client) {
    client.on('error', () => this.close());
    client.once('close', () => {
      this.alive = false;
      this.server?.close();
    });
  }
  close() {
    this.alive = false;
    this.server?.close();
    this.client.end();
  }
  async stageSnapshot(response: Response) {
    if (!response.body) throw new StudioError('DRIVE_FILE', 'Drive 快照为空。');
    // 首次自建快照尚无文件选择器授权时，流式转发数据，长期凭据保留在桌面端。
    const channel = await new Promise<ClientChannel>((resolve, reject) =>
      this.client.exec(
        'mkdir -p /content/mk-studio && cat > /content/mk-studio/ComfyUI_bundle.incoming && mv /content/mk-studio/ComfyUI_bundle.incoming /content/mk-studio/ComfyUI_bundle.tar.zst',
        (error, stream) => (error ? reject(error) : resolve(stream)),
      ),
    );
    const [closed] = await Promise.all([
      once(channel, 'close'),
      pipeline(Readable.fromWeb(response.body as any), channel),
    ]);
    if (closed[0] !== 0) throw new StudioError('DRIVE_FILE', '运行时接收快照失败。');
  }
  async run(
    action: string,
    params: Record<string, unknown> = {},
    onProgress?: (message: string) => void,
  ): Promise<any> {
    // 命令只包含固定脚本。用户输入和短期传输凭据走标准输入，不进入命令行和历史记录。
    const command =
      'python3 -c "import base64;exec(base64.b64decode(\'' +
      Buffer.from(worker).toString('base64') +
      '\'))"';
    return new Promise((resolve, reject) => {
      const disconnected = () =>
        reject(new StudioError('COLAB_DISCONNECTED', 'SSH 已断开，请重连并重试。'));
      this.client.once('close', disconnected);
      this.client.exec(command, (error, channel: ClientChannel) => {
        if (error) {
          this.client.off('close', disconnected);
          reject(error);
          return;
        }
        let output = '';
        channel.on('data', (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-2_000_000);
        });
        const progress = createInterface({ input: channel.stderr });
        progress.on('line', (line) => {
          try {
            const data = JSON.parse(line);
            if (typeof data.progress === 'string') {
              this.progress = data.progress.slice(0, 2000);
              (onProgress ?? this.onProgress)?.(this.progress!);
            }
          } catch {
            /* 仅展示远端脚本生成的结构化进度。 */
          }
        });
        channel.once('error', disconnected);
        channel.once('close', (code: number) => {
          this.client.off('close', disconnected);
          try {
            const result = JSON.parse(output.trim());
            if (code !== 0 || result.error)
              throw new StudioError('COLAB_WORKER', result.error ?? '远程脚本未完成。');
            resolve(result);
          } catch (error) {
            reject(
              error instanceof StudioError
                ? error
                : new StudioError('COLAB_WORKER', '远程脚本中断，请检查运行时磁盘及环境。'),
            );
          }
        });
        channel.end(JSON.stringify({ action, ...params }));
      });
    });
  }
  private createTunnelListener() {
    return createServer((socket) => {
      this.client.forwardOut('127.0.0.1', 0, '127.0.0.1', 8188, (error, stream) => {
        if (error) {
          socket.destroy();
          return;
        }
        socket.on('error', () => stream.destroy());
        stream.on('error', () => socket.destroy());
        socket.once('close', () => stream.destroy());
        stream.once('close', () => socket.destroy());
        socket.pipe(stream).pipe(socket);
      });
    });
  }

  private async checkTunnel(server: Server) {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new StudioError('COLAB_TUNNEL', '本地隧道未就绪。');
    const url = 'http://127.0.0.1:' + address.port;
    const response = await fetch(url + '/system_stats', { signal: AbortSignal.timeout(15000) });
    if (!response.ok || !(await response.json()).system)
      throw new StudioError('COLAB_TUNNEL', '本机通过 SSH 尚未访问到 ComfyUI。');
    return url;
  }

  async tunnel(
    previousPort: number | undefined,
    reservedPorts: ReadonlySet<number>,
    fixedPort: number | null = null,
  ) {
    if (fixedPort !== null && reservedPorts.has(fixedPort))
      throw new StudioError(
        'COLAB_TUNNEL',
        `端口 ${fixedPort} 已为本机 ComfyUI 预留，请选择其他端口。`,
      );
    const currentAddress = this.server?.address();
    if (
      this.server &&
      currentAddress &&
      typeof currentAddress !== 'string' &&
      !reservedPorts.has(currentAddress.port) &&
      (fixedPort === null || fixedPort === currentAddress.port)
    )
      return this.checkTunnel(this.server);

    const server = this.createTunnelListener();
    try {
      // 旧版本可能记住了本机 ComfyUI 的端口。优先复用可用地址，冲突时由系统分配。
      let port =
        fixedPort ??
        (previousPort && !reservedPorts.has(previousPort) ? previousPort : defaultColabTunnelPort);
      if (reservedPorts.has(port)) port = 0;
      while (true) {
        server.listen(port, '127.0.0.1');
        try {
          await once(server, 'listening');
        } catch (error) {
          if (
            !port ||
            !['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
          )
            throw error;
          if (fixedPort !== null)
            throw new StudioError(
              'COLAB_TUNNEL',
              `无法使用端口 ${fixedPort}，请检查占用情况或选择其他端口。`,
            );
          port = 0;
          continue;
        }
        const bound = server.address();
        if (bound && typeof bound !== 'string' && !reservedPorts.has(bound.port)) break;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        port = 0;
      }
      // 新监听通过远端健康检查后再替换旧入口，改错端口仍可从原地址继续访问。
      const url = await this.checkTunnel(server);
      if (!this.alive) throw new StudioError('COLAB_DISCONNECTED', 'SSH 已断开，请重新连接。');
      this.server?.close();
      this.server = server;
      return url;
    } catch (error) {
      if (server.listening) server.close();
      throw error;
    }
  }
}
