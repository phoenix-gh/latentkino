import { openAsBlob, createWriteStream } from 'node:fs';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildHeaders } from '../settings/headers';
import {
  assert,
  StudioError,
  type ComfyService,
  type ApiWorkflow,
  type Workflow,
} from '../../shared/domain';
export interface RemoteOutput {
  nodeId: string;
  filename: string;
  subfolder: string;
  type: string;
  /** 平台直接给出的结果地址（RunningHub）；ComfyUI 原生输出没有，按 /view 下载。 */
  url?: string;
}
export class ComfyClient {
  constructor(private service: ComfyService) {
    assert(!service.colab || service.baseUrl, 'COLAB_OFF', '请先连接 Colab 本地隧道。');
  }
  async json(path: string, init: RequestInit = {}): Promise<any> {
    let response: Response;
    try {
      response = await fetch(this.service.baseUrl + path, {
        ...init,
        headers: buildHeaders(
          init.body ? { 'Content-Type': 'application/json' } : {},
          this.service.headers,
        ),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new StudioError(
        'COMFY_CONNECTION_FAILED',
        'ComfyUI 连接中断，请查看历史状态，不要重复提交。',
      );
    }
    if (!response.ok)
      throw new StudioError('COMFY_HTTP_ERROR', `ComfyUI 返回 HTTP ${response.status}。`);
    try {
      return await response.json();
    } catch {
      throw new StudioError('COMFY_INVALID_RESPONSE', 'ComfyUI 没有返回有效响应。');
    }
  }
  async cancelAll() {
    for (const [path, body] of [
      ['/queue', { clear: true }],
      ['/interrupt', {}],
    ] as const) {
      let response: Response;
      try {
        response = await fetch(this.service.baseUrl + path, {
          method: 'POST',
          redirect: 'error',
          headers: buildHeaders({ 'Content-Type': 'application/json' }, this.service.headers),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        throw new StudioError(
          'COMFY_CANCEL_UNCONFIRMED',
          '无法确认任务已取消，暂不关机，请检查 ComfyUI。',
        );
      }
      assert(
        response.ok,
        'COMFY_CANCEL_FAILED',
        `取消任务失败（HTTP ${response.status}），暂不关机。`,
      );
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      const queue = await this.json('/queue');
      assert(
        Array.isArray(queue.queue_running) && Array.isArray(queue.queue_pending),
        'CLOUD_QUEUE_UNKNOWN',
        '无法确认远端队列，暂不关机。',
      );
      if (!queue.queue_running.length && !queue.queue_pending.length) return;
      if (attempt < 19) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new StudioError('CLOUD_REMOTE_BUSY', '任务仍在停止中，暂未关机，请稍后重试。');
  }
  /** 仅删除指定排队任务；中断执行前重新核对运行编号，避免误停其他客户端任务。 */
  async cancelTask(promptId: string) {
    const post = async (path: string, body: unknown) => {
      // 取消接口成功时可以返回空响应体，不强制解析 JSON。
      const response = await fetch(this.service.baseUrl + path, {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, this.service.headers),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
        redirect: 'error',
      });
      assert(response.ok, 'COMFY_CANCEL_FAILED', `取消任务失败（HTTP ${response.status}）。`);
    };
    await post('/queue', { delete: [promptId] });
    const queue = await this.json('/queue');
    assert(
      Array.isArray(queue.queue_running) && Array.isArray(queue.queue_pending),
      'COMFY_CANCEL_UNCONFIRMED',
      '无法核对远端队列，请在 ComfyUI 确认任务是否已取消。',
    );
    if (queue.queue_running?.some((entry: unknown[]) => entry[1] === promptId)) {
      await post('/interrupt', { prompt_id: promptId });
    }
  }
  /**
   * 轻量就绪检查：只确认 ComfyUI 已在应答。/system_stats 只有几百字节；
   * 完整节点列表可能有几 MB，云实例网络慢时会超过请求超时，留给“测试连接”使用。
   */
  async ping() {
    const stats = await this.json('/system_stats');
    assert(
      stats && typeof stats === 'object' && 'system' in stats,
      'COMFY_INVALID_RESPONSE',
      'ComfyUI 未返回有效的系统信息。',
    );
  }
  async check() {
    const info = await this.json('/object_info');
    assert(
      info &&
        typeof info === 'object' &&
        !Array.isArray(info) &&
        Object.values(info).every((value) => value && typeof value === 'object'),
      'COMFY_INVALID_RESPONSE',
      'ComfyUI 未返回有效的节点信息。',
    );
    return { connected: true, nodeCount: Object.keys(info).length };
  }
  async upload(path: string, mime: string) {
    const form = new FormData();
    form.set('image', await openAsBlob(path, { type: mime }), basename(path));
    form.set('type', 'input');
    form.set('overwrite', 'false');
    const response = await fetch(this.service.baseUrl + '/upload/image', {
      method: 'POST',
      headers: buildHeaders({}, this.service.headers),
      body: form,
      signal: AbortSignal.timeout(120000),
    });
    assert(response.ok, 'UPLOAD_FAILED', '素材上传失败；请检查工作流及服务是否支持此输入类型。');
    const result: any = await response.json();
    assert(result.name, 'UPLOAD_FAILED');
    return result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
  }
  async submit(prompt: ApiWorkflow, correlationId: string): Promise<string> {
    let response: Response;
    try {
      response = await fetch(this.service.baseUrl + '/prompt', {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, this.service.headers),
        body: JSON.stringify({
          prompt,
          client_id: correlationId,
          prompt_id: correlationId,
          extra_data: { mk_studio_job: correlationId },
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new StudioError(
        'SUBMISSION_UNCERTAIN',
        '提交响应丢失，正在核对服务队列；不会重复提交。',
      );
    }
    if (response.status >= 400 && response.status < 500)
      throw new StudioError('COMFY_REJECTED', 'ComfyUI 拒绝了工作流，请检查节点、模型与参数。');
    if (!response.ok)
      throw new StudioError('SUBMISSION_UNCERTAIN', '服务状态不明确，需要核对任务。');
    let body: any;
    try {
      body = await response.json();
    } catch {
      throw new StudioError('SUBMISSION_UNCERTAIN');
    }
    assert(body.prompt_id, 'SUBMISSION_UNCERTAIN');
    return body.prompt_id;
  }
  async findAccepted(correlationId: string): Promise<string | undefined> {
    const queue = await this.json('/queue');
    for (const item of [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])])
      if (
        item[1] === correlationId ||
        item[3]?.mk_studio_job === correlationId ||
        item[3]?.client_id === correlationId
      )
        return item[1];
    const history = await this.json('/history?max_items=100');
    for (const [id, h] of Object.entries<any>(history))
      if (
        id === correlationId ||
        h.prompt?.[3]?.mk_studio_job === correlationId ||
        h.prompt?.[3]?.client_id === correlationId
      )
        return id;
  }
  /**
   * 查询已提交任务的状态。missing 表示服务正常应答，但队列和历史里都没有这个任务：
   * ComfyUI 的历史只存在内存里，服务重启后已提交的任务就再也查不到。
   * 查完队列后再查一次历史，避免任务恰好在两次查询之间完成而被误判为丢失。
   */
  async query(id: string): Promise<{
    state: 'queued' | 'running' | 'completed' | 'failed' | 'unknown' | 'missing';
    history?: any;
    /** 失败时给用户看的原因；ComfyUI 不提供，由调用方使用默认说明。 */
    error?: string;
  }> {
    const fromHistory = async () => {
      const item = (await this.json('/history/' + encodeURIComponent(id)))[id];
      if (item?.status?.status_str === 'error') return { state: 'failed' as const, history: item };
      if (item?.status?.completed || item?.status?.status_str === 'success')
        return { state: 'completed' as const, history: item };
      return item ? { state: 'unknown' as const } : undefined;
    };
    const first = await fromHistory();
    if (first && first.state !== 'unknown') return first;
    const queue = await this.json('/queue');
    if (queue.queue_running?.some((x: any) => x[1] === id)) return { state: 'running' };
    if (queue.queue_pending?.some((x: any) => x[1] === id)) return { state: 'queued' };
    const second = await fromHistory();
    if (second) return second;
    return { state: first ? 'unknown' : 'missing' };
  }
  outputs(history: any, nodeIds: string[]): RemoteOutput[] {
    return nodeIds.flatMap((nodeId) => {
      const out = history.outputs?.[nodeId] ?? {};
      return [
        ...(out.images ?? []),
        ...(out.gifs ?? []),
        ...(out.videos ?? []),
        ...(out.audio ?? []),
      ]
        .filter((x) => typeof x.filename === 'string')
        .map((x) => ({
          nodeId,
          filename: x.filename,
          subfolder: x.subfolder ?? '',
          type: x.type ?? 'output',
        }));
    });
  }
  async download(output: RemoteOutput, target: string) {
    const query = new URLSearchParams({
      filename: output.filename,
      subfolder: output.subfolder,
      type: output.type,
    });
    const response = await fetch(`${this.service.baseUrl}/view?${query}`, {
      headers: buildHeaders({}, this.service.headers),
      signal: AbortSignal.timeout(600000),
    });
    assert(
      response.ok && response.body,
      'DOWNLOAD_FAILED',
      '结果下载失败，可稍后继续获取同一任务。',
    );
    await pipeline(
      Readable.fromWeb(response.body as any),
      createWriteStream(target, { flags: 'wx' }),
    );
  }
}
