/** 仙宫云实例的标准 TCP SSH 客户端，执行远端 Python 脚本管理插件与模型。 */
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { StudioError } from '../../shared/domain';
import type { XiangongSshConfig } from './types';
import worker from './xiangong-worker.py?raw';

const workerScriptBase64 = Buffer.from(worker).toString('base64');

export interface XiangongSshConnection {
  alive: boolean;
  progress?: string;
  onProgress?: (message: string) => void;
  close(): void;
  run(
    action: string,
    params?: Record<string, unknown>,
    onProgress?: (message: string) => void,
  ): Promise<any>;
}

/** 根据仙宫云 Open API 返回的 SSH 信息建立连接；凭据仅留在内存，不出现在错误文本或日志中。 */
export async function connectXiangongSsh(
  config: XiangongSshConfig,
): Promise<XiangongSshConnection> {
  const client = new Client();
  const swallowError = () => {};
  client.on('error', swallowError);
  if (config.password) {
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => config.password!));
    });
  }
  const connectOptions: ConnectConfig = {
    host: config.host,
    port: config.port,
    username: config.username,
    readyTimeout: 20000,
    keepaliveInterval: 15000,
    ...(config.password ? { password: config.password, tryKeyboard: true } : {}),
    ...(config.privateKey ? { privateKey: config.privateKey } : {}),
  };
  try {
    const ready = once(client, 'ready');
    client.connect(connectOptions);
    await ready;
    return new XiangongSsh(client);
  } catch {
    client.destroy();
    throw new StudioError(
      'CLOUD_SSH_FAILED',
      '无法通过 SSH 连接仙宫云实例，请确认实例已运行且网络通畅。',
    );
  }
}

export class XiangongSsh implements XiangongSshConnection {
  alive = true;
  progress?: string;
  onProgress?: (message: string) => void;

  constructor(private client: Client) {
    client.on('error', () => this.close());
    client.once('close', () => {
      this.alive = false;
    });
  }

  close() {
    this.alive = false;
    this.client.end();
  }

  async run(
    action: string,
    params: Record<string, unknown> = {},
    onProgress?: (message: string) => void,
  ): Promise<any> {
    // 补充常见 conda/python 路径，避免非交互 SSH 找不到 python3；业务参数走 stdin，不进命令行。
    const command =
      'PATH="$PATH:/usr/local/bin:/opt/conda/bin:/root/miniconda3/bin:/root/anaconda3/bin" ' +
      'python3 -c "import base64;exec(base64.b64decode(\'' +
      workerScriptBase64 +
      '\'))"';

    return new Promise((resolve, reject) => {
      const disconnected = () =>
        reject(new StudioError('CLOUD_SSH_DISCONNECTED', '仙宫云 SSH 已断开，请稍后重试。'));
      this.client.once('close', disconnected);
      this.client.exec(command, (error, channel: ClientChannel) => {
        if (error) {
          this.client.off('close', disconnected);
          reject(new StudioError('CLOUD_SSH_FAILED', '无法在仙宫云实例上启动远端脚本，请重试。'));
          return;
        }
        let output = '';
        channel.on('data', (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-2_000_000);
        });
        const progressLines = createInterface({ input: channel.stderr });
        progressLines.on('line', (line) => {
          try {
            const data = JSON.parse(line);
            if (typeof data.progress === 'string') {
              const message = data.progress.slice(0, 2000);
              this.progress = message;
              (onProgress ?? this.onProgress)?.(message);
            }
          } catch {
            /* 仅转发结构化进度，忽略非 JSON 警告行。 */
          }
        });
        channel.once('error', disconnected);
        channel.once('close', (code: number) => {
          this.client.off('close', disconnected);
          try {
            // 仅解析最后一行 JSON，避免某些系统 shell 启动时打印无关文本干扰解析。
            const lines = output.trim().split(/\r?\n/).filter(Boolean);
            const lastLine = lines.at(-1) ?? '';
            const result = JSON.parse(lastLine);
            if (code !== 0 || result.error) {
              throw new StudioError('CLOUD_WORKER', result.error ?? '远程脚本未完成。');
            }
            resolve(result);
          } catch (parseError) {
            reject(
              parseError instanceof StudioError
                ? parseError
                : new StudioError(
                    'CLOUD_WORKER',
                    '远程脚本中断或环境未安装 Python 3，请检查仙宫云实例状态。',
                  ),
            );
          }
        });
        channel.end(JSON.stringify({ action, ...params }));
      });
    });
  }
}
