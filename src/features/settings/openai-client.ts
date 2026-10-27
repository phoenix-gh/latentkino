import OpenAI from 'openai';
import type { Provider } from '../../shared/domain';
import { buildHeaders } from './headers';

/** 供应商凭据只取当前配置；SDK 负责协议，业务层继续决定失败后的任务处理。 */
export function createOpenAiClient(
  configuration: Pick<Provider, 'baseUrl' | 'apiKey' | 'headers'>,
): OpenAI {
  const customHeaders = buildHeaders({}, configuration.headers ?? []);
  const omittedEnvironmentHeaders = new Map<string, null>();
  // SDK 还会合并 OPENAI_CUSTOM_HEADERS；只读取头名并显式删除，避免另一账号的凭据串入。
  for (const line of (process.env.OPENAI_CUSTOM_HEADERS ?? '').split('\n')) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex < 0) continue;
    const headerName = line.slice(0, separatorIndex).trim();
    if (headerName) omittedEnvironmentHeaders.set(headerName, null);
  }
  const defaultHeaders = {
    ...Object.fromEntries(omittedEnvironmentHeaders),
    // 显式删除认证头使无密钥网关可用，不发送占位密钥，也不继承进程凭据。
    Authorization: configuration.apiKey ? `Bearer ${configuration.apiKey}` : null,
    ...Object.fromEntries(customHeaders.entries()),
  };
  return new OpenAI({
    baseURL: configuration.baseUrl.replace(/\/+$/, ''),
    // SDK 构造器要求非空密钥；无密钥时仅在内存占位，上面的 null 确保不发出该认证头。
    apiKey: configuration.apiKey || 'unused-local-gateway-key',
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    defaultHeaders,
    // 请求结果不明时由任务系统提示人工核查，SDK 不得隐式发起第二次生成。
    maxRetries: 0,
    fetchOptions: { redirect: 'error' },
    // 诊断统一交给已脱敏的业务日志，不启用 SDK 的原始请求体日志。
    logLevel: 'off',
  });
}
