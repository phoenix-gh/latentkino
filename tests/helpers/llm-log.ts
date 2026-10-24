import { ConsoleLlmLogger } from '../../src/features/logs/console';
import type { LlmLogEntry } from '../../src/shared/llm-log';
export class CapturedLlmLogs extends ConsoleLlmLogger {
  private entries: Map<string, LlmLogEntry>;
  constructor() {
    const entries = new Map<string, LlmLogEntry>();
    super((entry) => entries.set(entry.id, entry));
    this.entries = entries;
  }
  get(id: string) {
    return this.entries.get(id)!;
  }
  list() {
    return {
      items: [...this.entries.values()]
        .reverse()
        .map(({ request, response, ...summary }) => summary),
      total: this.entries.size,
    };
  }
}
