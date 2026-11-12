/**
 * RunningHub 任务接口客户端：对任务流程提供与 ComfyClient 相同的上传、提交、查询、下载方法，
 * 让已有工作流在本地填好参数后整份提交到 RunningHub 执行。
 *
 * - 工作流先按 RunningHub 工作流 ID 获取 API 格式 JSON，在本应用里绑定参数；提交时用
 *   “发起 ComfyUI 任务（高级）”把填好参数的完整工作流连同这个 workflowId 一起提交。
 * - 平台繁忙或并发已满时抛出 REMOTE_BUSY，由任务流程保持等待并稍后重新提交，不算失败。
 * - 平台没有按客户端编号查回任务的接口，提交结果不明时只能人工核对，不自动重复提交。
 */
import { openAsBlob, createWriteStream } from 'node:fs';
import { basename, extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assert, StudioError, type ApiWorkflow } from '../../shared/domain';
import type { RemoteOutput } from '../jobs/comfy-client';
import type { RunningHubInstanceType } from './runninghub-types';

export const RUNNINGHUB_BASE_URL = 'https://www.runninghub.cn';

/** 平台暂时没有资源或并发已满：稍后重新提交即可。 */
const BUSY_CODES = new Set([415, 421, 1003, 1010, 1011]);
/** 查询时表示任务不存在或已被清理。 */
const MISSING_CODES = new Set([423, 807, 1004]);
/** 常见拒绝原因的中文说明；其余错误码直接显示平台返回的信息。 */
const ERROR_HINTS: Record<number, string> = {
  301: '参数错误，请检查工作流参数。',
  380: 'RunningHub 上找不到这个工作流，请检查工作流 ID。',
  415: 'RunningHub 暂无可用机器，稍后自动重新提交。',
  416: 'RunningHub 钱包余额不足，请充值后重新生成。',
  421: 'RunningHub 并发已满，稍后自动重新提交。',
  433: '工作流校验未通过，请检查节点和模型是否在 RunningHub 上可用。',
  435: '没有可用的对应显存实例，请在 RunningHub 设置中更换显存档位。',
  801: '免费用户不支持 API 调用，请升级 RunningHub 账户。',
  802: 'RunningHub API Key 无效或已停用，请在云 GPU 中重新填写。',
  803: '工作流节点与参数不匹配。',
  810: '这个工作流尚未保存或未运行过，请在 RunningHub 上保存并手动运行一次。',
  812: 'RunningHub 企业账户余额不足。',
  1002: 'RunningHub API Key 无效，请在云 GPU 中重新填写。',
  1003: 'RunningHub 请求过于频繁，稍后自动重新提交。',
  1010: 'RunningHub 服务暂不可用，稍后自动重新提交。',
  1011: 'RunningHub 系统繁忙，稍后自动重新提交。',
  1501: '内容审核未通过，请修改提示词或参考图。',
  1505: '平台禁止生成真人，请修改提示词或参考图。',
};

export interface RunningHubAccountStatus {
  remainCoins?: string;
  remainMoney?: string | null;
  currency?: string | null;
  remainPoint?: number;
  currentTaskCounts?: string;
  apiType?: string;
}
export interface RunningHubQueueStatus {
  apiKeyType: string;
  concurrentLimit: number;
  runningCount: number;
  queuedCount: number;
}

function platformError(code: number, message: unknown, fallbackCode: string) {
  const text = ERROR_HINTS[code] ?? `RunningHub 返回错误 ${code}：${String(message || '未知错误')}`;
  return new StudioError(BUSY_CODES.has(code) ? 'REMOTE_BUSY' : fallbackCode, text);
}

export class RunningHubClient {
  constructor(
    private apiKey: string,
    private options: { workflowId?: string; instanceType?: RunningHubInstanceType } = {},
    private baseUrl = RUNNINGHUB_BASE_URL,
  ) {}

  private headers(json = true): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  /** 普通查询请求：连接失败或返回非 JSON 时抛出统一的连接错误。 */
  private async request(path: string, init: RequestInit, timeoutMs = 20000): Promise<any> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new StudioError('RUNNINGHUB_CONNECTION_FAILED', '无法连接 RunningHub，请检查网络。');
    }
    if (!response.ok)
      throw new StudioError('RUNNINGHUB_HTTP_ERROR', `RunningHub 返回 HTTP ${response.status}。`);
    try {
      return await response.json();
    } catch {
      throw new StudioError('RUNNINGHUB_INVALID_RESPONSE', 'RunningHub 没有返回有效响应。');
    }
  }

  /** 账户余额与当前任务数，同时用来验证 API Key。 */
  async accountStatus(): Promise<RunningHubAccountStatus> {
    const body = await this.request('/uc/openapi/accountStatus', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ apikey: this.apiKey }),
    });
    if (body?.code !== 0) throw platformError(Number(body?.code), body?.msg, 'RUNNINGHUB_REJECTED');
    return body.data ?? {};
  }

  /** Key 类型、并发上限与正在运行、排队的任务数。 */
  async queueStatus(): Promise<RunningHubQueueStatus> {
    const body = await this.request('/openapi/v2/queue/status', {
      method: 'GET',
      headers: this.headers(false),
    });
    if (body?.code !== 0) throw platformError(Number(body?.code), body?.msg, 'RUNNINGHUB_REJECTED');
    const data = body.data ?? {};
    return {
      apiKeyType: String(data.apiKeyType ?? ''),
      concurrentLimit: Number(data.concurrentLimit ?? 0),
      runningCount: Number(data.runningCount ?? 0),
      queuedCount: Number(data.queuedCount ?? 0),
    };
  }

  /** 获取 RunningHub 上的工作流（API 格式），平台返回的是 JSON 字符串。 */
  async getWorkflow(workflowId: string): Promise<ApiWorkflow> {
    const body = await this.request('/api/openapi/getJsonApiFormat', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ apiKey: this.apiKey, workflowId }),
    });
    if (body?.code !== 0) throw platformError(Number(body?.code), body?.msg, 'RUNNINGHUB_REJECTED');
    const prompt = body.data?.prompt;
    let template: unknown;
    try {
      template = typeof prompt === 'string' ? JSON.parse(prompt) : prompt;
    } catch {
      template = undefined;
    }
    assert(
      template && typeof template === 'object' && !Array.isArray(template),
      'RUNNINGHUB_INVALID_RESPONSE',
      'RunningHub 没有返回有效的 API 格式工作流。',
    );
    return template as ApiWorkflow;
  }

  /** 上传图片或音频，返回填入 LoadImage、LoadAudio 节点的 fileName。 */
  async upload(path: string, mime: string) {
    const form = new FormData();
    form.set('file', await openAsBlob(path, { type: mime }), basename(path));
    let response: Response;
    try {
      response = await fetch(this.baseUrl + '/openapi/v2/media/upload/binary', {
        method: 'POST',
        headers: this.headers(false),
        body: form,
        signal: AbortSignal.timeout(120000),
      });
    } catch {
      throw new StudioError('UPLOAD_FAILED', '素材上传到 RunningHub 失败，请检查网络。');
    }
    assert(response.ok, 'UPLOAD_FAILED', `素材上传失败（HTTP ${response.status}）。`);
    const body: any = await response.json().catch(() => undefined);
    if (body?.code !== 0) throw platformError(Number(body?.code), body?.message, 'UPLOAD_FAILED');
    assert(typeof body.data?.fileName === 'string', 'UPLOAD_FAILED', 'RunningHub 未返回文件名。');
    return body.data.fileName as string;
  }

  /**
   * 提交已经填好参数的完整工作流，返回 RunningHub 的 taskId。
   * correlationId 平台不保存，仅为与 ComfyClient 保持相同的调用方式。
   */
  async submit(prompt: ApiWorkflow, _correlationId: string): Promise<string> {
    assert(
      this.options.workflowId,
      'COMFY_REJECTED',
      '此工作流不是从 RunningHub 获取的，请在工作流中填写 RunningHub 工作流 ID 并获取后再提交。',
    );
    let response: Response;
    try {
      response = await fetch(this.baseUrl + '/task/openapi/create', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          apiKey: this.apiKey,
          workflowId: this.options.workflowId,
          workflow: JSON.stringify(prompt),
          instanceType: this.options.instanceType ?? 'default',
          addMetadata: false,
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new StudioError(
        'SUBMISSION_UNCERTAIN',
        '提交响应丢失，无法确认 RunningHub 是否已接受任务，请在 RunningHub 任务列表中核对；不会重复提交。',
      );
    }
    if (!response.ok)
      throw new StudioError(
        'SUBMISSION_UNCERTAIN',
        `RunningHub 返回 HTTP ${response.status}，请在 RunningHub 任务列表中核对任务。`,
      );
    const body: any = await response.json().catch(() => undefined);
    if (!body) throw new StudioError('SUBMISSION_UNCERTAIN', 'RunningHub 返回内容无法识别。');
    if (body.code !== 0) {
      const error = platformError(Number(body.code), body.msg, 'COMFY_REJECTED');
      const tips = typeof body.data?.promptTips === 'string' ? body.data.promptTips.trim() : '';
      if (tips && error.code === 'COMFY_REJECTED')
        throw new StudioError(error.code, `${error.message}（${tips.slice(0, 300)}）`);
      throw error;
    }
    const taskId = body.data?.taskId;
    assert(taskId, 'SUBMISSION_UNCERTAIN', 'RunningHub 未返回任务编号。');
    return String(taskId);
  }

  /** RunningHub 不能按客户端编号查回任务，提交结果不明时交给人工核对。 */
  async findAccepted(_correlationId: string): Promise<string | undefined> {
    return undefined;
  }
  /** 按平台任务编号取消，接口约定见 RunningHub 的取消 ComfyUI 任务文档。 */
  async cancelTask(taskId: string) {
    const response = await this.request('/task/openapi/cancel', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ apiKey: this.apiKey, taskId }),
    });
    assert(
      response.code === 0,
      'REMOTE_CANCEL_FAILED',
      'RunningHub 未确认取消任务，请在平台核对。',
    );
  }

  async query(taskId: string): Promise<{
    state: 'queued' | 'running' | 'completed' | 'failed' | 'unknown' | 'missing';
    history?: any;
    error?: string;
  }> {
    const body = await this.request('/openapi/v2/query', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ taskId }),
    });
    // 成功时字段直接在顶层；出错时可能是 { code, msg } 包装。
    const code = Number(body?.code ?? body?.errorCode ?? 0);
    if (MISSING_CODES.has(code)) return { state: 'missing' };
    const result = body?.data && typeof body.data === 'object' ? body.data : body;
    switch (String(result?.status ?? '').toUpperCase()) {
      case 'QUEUED':
        return { state: 'queued' };
      case 'RUNNING':
        return { state: 'running' };
      case 'SUCCESS':
        return { state: 'completed', history: result.results ?? [] };
      case 'FAILED':
      case 'CANCEL':
      case 'CANCELLED':
        return {
          state: 'failed',
          error: `RunningHub 执行失败：${result.errorMessage || result.errorCode || '未知原因'}`,
        };
      default:
        return { state: 'unknown' };
    }
  }

  /** 平台结果不带节点编号，全部结果都作为本任务的输出。 */
  outputs(results: any, _nodeIds: string[]): RemoteOutput[] {
    if (!Array.isArray(results)) return [];
    return results
      .filter((item) => typeof item?.url === 'string' && item.url)
      .map((item, index) => {
        const fromUrl = extname(new URL(item.url).pathname).replace('.', '');
        const extension = String(item.outputType || fromUrl || '').toLowerCase();
        return {
          nodeId: '',
          filename: `runninghub-${index + 1}.${extension}`,
          subfolder: '',
          type: 'output',
          url: item.url,
        };
      });
  }

  async download(output: RemoteOutput, target: string) {
    assert(output.url, 'DOWNLOAD_FAILED', '结果缺少下载地址。');
    let response: Response;
    try {
      response = await fetch(output.url, { signal: AbortSignal.timeout(600000) });
    } catch {
      throw new StudioError('DOWNLOAD_FAILED', '结果下载失败，可稍后继续获取同一任务。');
    }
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
