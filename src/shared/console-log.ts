import type { LlmLogEntry } from './llm-log';
export function writeLlmConsole(entry: LlmLogEntry) {
  const label = `[LLM] ${entry.status} · ${entry.context.stage ?? '请求'} · ${entry.model} · ${entry.id}`;
  if (entry.status === 'failed') console.error(label, entry);
  else console.info(label, entry);
}
