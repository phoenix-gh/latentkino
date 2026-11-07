export type LlmStopReason = 'content_filter' | 'length';

/**
 * 输出被截断的原因：内容过滤或长度上限。网关通常仍返回 HTTP 200，
 * Responses 写在 status=incomplete 的 incomplete_details.reason，Chat Completions 写在 finish_reason。
 * 其他未完成原因按长度截断处理，正常结束返回 undefined。
 */
export function readLlmStopReason(
  data: any,
  apiType?: 'chat-completions' | 'responses',
): LlmStopReason | undefined {
  if (!data || typeof data !== 'object') return;
  if (apiType === 'responses' || (!apiType && Array.isArray(data.output))) {
    if (data.status !== 'incomplete') return;
    return data.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length';
  }
  const finishReason = data.choices?.[0]?.finish_reason;
  if (finishReason === 'content_filter') return 'content_filter';
  if (finishReason === 'length') return 'length';
}

/** Extract only completed assistant text; reasoning and tool items are not prose. */
export function readLlmText(data: any, apiType?: 'chat-completions' | 'responses'): string {
  if (!data || typeof data !== 'object') return '';
  if (apiType === 'responses' || (!apiType && Array.isArray(data.output))) {
    if (data.error || (data.status && data.status !== 'completed')) return '';
    return Array.isArray(data.output)
      ? data.output
          .filter(
            (item: any) =>
              item?.type === 'message' && (!item.status || item.status === 'completed'),
          )
          .flatMap((item: any) =>
            Array.isArray(item.content)
              ? item.content
                  .filter(
                    (part: any) => part?.type === 'output_text' && typeof part.text === 'string',
                  )
                  .map((part: any) => part.text)
              : [],
          )
          .join('')
      : '';
  }
  return typeof data.choices?.[0]?.message?.content === 'string'
    ? data.choices[0].message.content
    : '';
}
