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
