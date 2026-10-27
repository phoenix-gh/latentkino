import { assert, StudioError, type HeaderConfig } from '../../shared/domain';
import OpenAI from 'openai';
import { createOpenAiClient } from './openai-client';

interface ModelListResponse {
  data?: { id?: unknown }[];
}

// 只负责模型列表协议与网络错误；草稿凭据由设置服务解析，不在此保存任何配置。
export async function fetchAvailableModels(
  baseUrl: string,
  apiKey: string,
  customHeaders: HeaderConfig[],
): Promise<string[]> {
  let response: Response;
  try {
    const client = createOpenAiClient({ baseUrl, apiKey, headers: customHeaders });
    response = await client.models
      .list({
        timeout: 30000,
        signal: AbortSignal.timeout(30000),
      })
      .asResponse();
  } catch (error) {
    if (error instanceof OpenAI.APIError && typeof error.status === 'number') {
      throw new StudioError(
        'MODEL_LIST_FAILED',
        `获取模型列表失败（HTTP ${error.status}），请检查接口地址、认证及服务是否支持 /models。`,
      );
    }
    throw new StudioError(
      'MODEL_LIST_FAILED',
      '无法获取模型列表，请检查地址、网络和自定义请求头。',
    );
  }
  assert(
    response.ok,
    'MODEL_LIST_FAILED',
    `获取模型列表失败（HTTP ${response.status}），请检查接口地址、认证及服务是否支持 /models。`,
  );
  let body: ModelListResponse | null;
  try {
    body = await response.json();
  } catch {
    throw new StudioError('MODEL_LIST_FAILED', '服务未返回有效的模型列表 JSON。');
  }
  assert(
    Array.isArray(body?.data),
    'MODEL_LIST_FAILED',
    '服务返回的模型列表格式不受支持，应包含 data 数组。',
  );
  const modelIds = body.data.flatMap((model) =>
    typeof model?.id === 'string' && model.id.trim() ? [model.id.trim()] : [],
  );
  return [...new Set(modelIds)].sort();
}
