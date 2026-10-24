import type { Mapping } from '../../shared/domain';
export function mergeSuggestedBindings(current: Mapping[], suggestions: Mapping[]) {
  const next = current.map((m) => ({ ...m }));
  let added = 0;
  for (const suggestion of suggestions) {
    if (next.some((m) => m.nodeId === suggestion.nodeId && m.input === suggestion.input)) continue;
    const empty = next.findIndex((m) => m.source === suggestion.source && !m.nodeId && !m.input);
    if (empty >= 0) next[empty] = { ...suggestion };
    else next.push({ ...suggestion });
    added++;
  }
  return { mappings: next, added };
}
