import { randomUUID } from 'node:crypto';
import type { LlmLogEntry } from '../../shared/llm-log';
import { writeLlmConsole } from '../../shared/console-log';
export interface LlmLogger {
  start(input: Omit<LlmLogEntry, 'id' | 'startedAt' | 'status'>): string;
  finish(id: string, patch: Partial<LlmLogEntry>): void;
}
export class ConsoleLlmLogger implements LlmLogger {
  private pending = new Map<string, LlmLogEntry>();
  constructor(private emit: (entry: LlmLogEntry) => void = writeLlmConsole) {}
  start(input: Omit<LlmLogEntry, 'id' | 'startedAt' | 'status'>) {
    const entry: LlmLogEntry = {
      ...input,
      id: randomUUID(),
      startedAt: new Date().toISOString(),
      status: 'pending',
    };
    this.pending.set(entry.id, entry);
    try {
      this.emit(entry);
    } catch {
      /* Console output must not affect a model request. */
    }
    return entry.id;
  }
  finish(id: string, patch: Partial<LlmLogEntry>) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    try {
      this.emit({
        ...entry,
        ...patch,
        id,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - Date.parse(entry.startedAt),
      });
    } catch {
      /* Console output must not affect a model result. */
    }
  }
}
