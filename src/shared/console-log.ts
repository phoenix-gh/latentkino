import type { LlmLogEntry } from './llm-log';
import { readLlmText } from './llm-protocol';

const STATUS_LABELS: Record<LlmLogEntry['status'], string> = {
  pending: '请求中',
  succeeded: '已完成',
  failed: '失败',
  interrupted: '已中断',
};

function formatDuration(entry: LlmLogEntry): string {
  if (entry.durationMs === undefined) return '等待返回';
  return entry.durationMs < 1000
    ? `${entry.durationMs} ms`
    : `${(entry.durationMs / 1000).toFixed(2)} s`;
}

/** 标题里的时间：请求中显示开始时间，结束后显示结束时间，按本机时区写成 时:分:秒。 */
function formatClock(entry: LlmLogEntry): string {
  const time = new Date(entry.finishedAt ?? entry.startedAt);
  if (Number.isNaN(time.getTime())) return '--:--:--';
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function readMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  // 图片仍可在完整请求中检查，正文只提取文字，避免重复展开大段 base64。
  return content
    .filter(
      (part): part is Record<string, unknown> =>
        isRecord(part) && (part.type === 'text' || part.type === 'input_text'),
    )
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function writeRequestMessages(request: LlmLogEntry['request']): void {
  const messages = request.messages ?? request.input;
  if (typeof messages === 'string') {
    console.info(`[LLM] 请求消息 1 · user\n${messages}`);
    return;
  }
  if (!Array.isArray(messages)) return;
  messages.forEach((message: unknown, index: number) => {
    if (!isRecord(message)) return;
    const text = readMessageText(message.content);
    if (!text) return;
    const role = typeof message.role === 'string' ? message.role : 'message';
    console.info(`[LLM] 请求消息 ${index + 1} · ${role}\n${text}`);
  });
}

function writeDetails(entry: LlmLogEntry): void {
  console.info('[LLM] 请求信息', {
    id: entry.id,
    status: entry.status,
    provider: entry.provider,
    model: entry.model,
    endpoint: entry.endpoint,
    startedAt: entry.startedAt,
    finishedAt: entry.finishedAt,
    durationMs: entry.durationMs,
    httpStatus: entry.httpStatus,
  });
  console.info('[LLM] 业务上下文 / 模板', entry.context);
  writeRequestMessages(entry.request);
  console.info('[LLM] 实际请求 JSON', entry.request);
  if (entry.response !== undefined) {
    const responseText =
      typeof entry.response === 'string' ? entry.response : readLlmText(entry.response);
    if (responseText) console.info(`[LLM] 返回正文\n${responseText}`);
    console.info('[LLM] 实际返回 JSON', entry.response);
  }
  if (entry.status === 'failed') {
    if (entry.error) console.error('[LLM] 请求错误', entry.error);
    console.error('[LLM] 完整日志', entry);
  } else if (entry.status === 'interrupted') {
    if (entry.error) console.warn('[LLM] 中断原因', entry.error);
    console.warn('[LLM] 完整日志', entry);
  } else {
    if (entry.error) console.info('[LLM] 请求说明', entry.error);
    console.info('[LLM] 完整日志', entry);
  }
}

/** 每个事件独立同步输出并关闭分组，避免并发请求把彼此的正文嵌套在一起。 */
export function writeLlmConsole(entry: LlmLogEntry) {
  try {
    const title = `[LLM] ${formatClock(entry)} · ${STATUS_LABELS[entry.status]} · ${entry.context.stage ?? '请求'} · ${entry.model} · ${formatDuration(entry)} · #${entry.id.slice(0, 8)}`;
    console.groupCollapsed(title);
    try {
      writeDetails(entry);
    } finally {
      console.groupEnd();
    }
  } catch {
    // DevTools 或日志格式异常不能中断当前业务事件处理。
  }
}
