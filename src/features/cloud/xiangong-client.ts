import { assert, StudioError } from '../../shared/domain';
import type { CloudInstance, XiangongSshConfig } from './types';

function parseSshPort(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (parsed >= 1 && parsed <= 65535) return parsed;
    }
  }
  return undefined;
}

/** 仅解析真实私钥 PEM，避免把公钥或密钥名误传给 ssh2 导致连接异常。 */
function parseSshPrivateKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(trimmed) ? trimmed : undefined;
}

function parseSshConfig(value: any): XiangongSshConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const host = typeof value.ssh_domain === 'string' ? value.ssh_domain.trim() : '';
  const port = parseSshPort(value.ssh_port);
  if (!host || !port) return undefined;
  const username =
    typeof value.ssh_user === 'string' && value.ssh_user.trim() ? value.ssh_user.trim() : 'root';
  const password =
    typeof value.password === 'string' && value.password.length > 0 ? value.password : undefined;
  const privateKey = parseSshPrivateKey(value.ssh_key);
  if (!password && !privateKey) return undefined;
  return { host, port, username, password, privateKey };
}

// Only allowlisted instance fields leave the adapter. Responses may also contain SSH passwords and tokens.
function instance(value: any): CloudInstance {
  assert(
    value && typeof value.id === 'string' && typeof value.status === 'string',
    'CLOUD_INVALID_RESPONSE',
    '仙宫云未返回有效的实例信息。',
  );
  const ssh = parseSshConfig(value);
  return {
    webUrl: typeof value.web_url === 'string' ? value.web_url : undefined,
    gpuReleased:
      value.retain === true || value.retain === 1
        ? true
        : value.retain === false || value.retain === 0
          ? false
          : undefined,
    id: value.id,
    name: typeof value.name === 'string' ? value.name : value.id,
    status: value.status,
    gpuModel: typeof value.gpu_model === 'string' ? value.gpu_model : undefined,
    gpuCount: typeof value.gpu_used === 'number' ? value.gpu_used : undefined,
    pricePerHour: typeof value.price_per_hour === 'number' ? value.price_per_hour : undefined,
    storagePricePerHour: typeof value.retain_price === 'number' ? value.retain_price : undefined,
    sshAvailable: ssh ? true : undefined,
  };
}
export class XiangongClient {
  constructor(
    private token: string,
    private baseUrl = 'https://api.xiangongyun.com',
  ) {}
  private async request(path: string, body?: { id: string }): Promise<any> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
        redirect: 'error',
      });
    } catch {
      throw new StudioError(
        body ? 'CLOUD_COMMAND_UNCERTAIN' : 'CLOUD_CONNECTION_FAILED',
        body
          ? '命令响应未确认，请刷新实例状态；不会自动重复发送。'
          : '无法连接仙宫云，请检查网络和访问令牌。',
      );
    }
    if (response.status >= 500 && body)
      throw new StudioError('CLOUD_COMMAND_UNCERTAIN', '命令结果未确认，请刷新实例状态。');
    assert(response.ok, 'CLOUD_HTTP_ERROR', `仙宫云返回 HTTP ${response.status}，请检查账号权限。`);
    let result: any;
    try {
      result = await response.json();
    } catch {
      throw new StudioError(
        body ? 'CLOUD_COMMAND_UNCERTAIN' : 'CLOUD_INVALID_RESPONSE',
        '仙宫云返回内容无法识别，请刷新状态。',
      );
    }
    assert(result && typeof result === 'object', 'CLOUD_INVALID_RESPONSE');
    const successCode = result.code === 0 || result.code === 200;
    if (result.success === false || (typeof result.code === 'number' && !successCode)) {
      const raw =
        typeof result.msg === 'string'
          ? result.msg
          : typeof result.message === 'string'
            ? result.message
            : '';
      const reason = raw
        .split(this.token)
        .join('[已隐藏]')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 400);
      const noGpu =
        path === '/open/instance/boot' &&
        /(?:无|没有|暂无)(?:可用的?|空闲的?|足够的?)\s*(?:gpu|显卡)|(?:无|没有|暂无)\s*(?:gpu|显卡)\s*可用|(?:gpu|显卡)(?:资源|数量)?(?:不足|\s*(?:暂无|无|没有)可用)|可用\s*(?:gpu|显卡)(?:数量)?不足|no\s+available\s+gpus?|no\s+gpus?\s+available|insufficient\s+gpu\s*(?:resources?|capacity|count)/i.test(
          raw,
        );
      throw new StudioError(
        noGpu ? 'CLOUD_NO_GPU' : 'CLOUD_REJECTED',
        noGpu
          ? '暂无可用 GPU，可使用高级开机每 3 秒自动重试。'
          : `仙宫云未接受请求（代码 ${typeof result.code === 'number' ? result.code : '未知'}）${reason ? `：${reason}` : '，请在平台核对权限、余额与实例状态。'}`,
      );
    }
    assert(
      result.success === true || successCode,
      body ? 'CLOUD_COMMAND_UNCERTAIN' : 'CLOUD_INVALID_RESPONSE',
      '仙宫云未返回明确的成功状态。',
    );
    return result.data ?? result;
  }
  async accountName(): Promise<string> {
    const result = await this.request('/open/whoami');
    const nickname = typeof result.nickname === 'string' ? result.nickname.trim() : '';
    const uuid = typeof result.uuid === 'string' ? result.uuid.trim() : '';
    assert(
      nickname || uuid,
      'CLOUD_ACCOUNT_NAME_REQUIRED',
      '未能获取账号名称，请重试或手动填写名称。',
    );
    return nickname || `仙宫云 ${uuid}`;
  }
  async list(): Promise<CloudInstance[]> {
    const result = await this.request('/open/instances');
    assert(Array.isArray(result.list), 'CLOUD_INVALID_RESPONSE', '仙宫云未返回实例列表。');
    return result.list.map(instance);
  }
  async get(id: string): Promise<CloudInstance> {
    const result = await this.request('/open/instance/' + encodeURIComponent(id));
    return instance(result.instance ?? result);
  }
  /** 仅限后台 runner 建立 SSH 连接时按需读取，返回值不得持久化或传给前端。 */
  async getSshConfig(id: string): Promise<XiangongSshConfig> {
    const result = await this.request('/open/instance/' + encodeURIComponent(id));
    const raw = result.instance ?? result;
    const remote = instance(raw);
    assert(remote.id === id, 'CLOUD_INVALID_RESPONSE', '仙宫云返回的实例编号不匹配。');
    assert(remote.status === 'running', 'CLOUD_NOT_RUNNING', '实例未在运行，无法建立 SSH 连接。');
    const ssh = parseSshConfig(raw);
    assert(ssh, 'CLOUD_SSH_UNAVAILABLE', '仙宫云未返回该实例的 SSH 连接信息，请确认实例已运行。');
    return ssh;
  }
  async boot(id: string) {
    await this.request('/open/instance/boot', { id });
  }
  async shutdown(id: string, release: boolean) {
    await this.request(
      release ? '/open/instance/shutdown_release_gpu' : '/open/instance/shutdown',
      { id },
    );
  }
}
