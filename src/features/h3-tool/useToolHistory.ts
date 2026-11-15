import { useEffect, useState } from 'react';
import { unwrap } from '../../renderer/ui';
import type { ToolHistoryItem } from './types';

/** 订阅现有任务更新，切页不影响后台执行；旧请求不能覆盖较新的历史结果。 */
export function useToolHistory(
  kind: 'h3-video' | 'h3-image' | 'h3-board' | 'speech',
  offset = 0,
  filter?: {
    sessionId?: string;
    targetKey?: string;
    successfulOnly?: boolean;
    selectedId?: string;
  },
) {
  const [items, setItems] = useState<ToolHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ToolHistoryItem>();
  useEffect(() => {
    let live = true;
    let sequence = 0;
    async function load() {
      const request = ++sequence;
      try {
        const history = await unwrap(
          window.studio.h3Tool.list({ kind, offset, limit: 20, ...filter }),
        );
        if (!live || request !== sequence) return;
        setItems(history.items);
        setTotal(history.total);
        setSelected(history.selected);
        setError('');
      } catch (failure) {
        if (live && request === sequence)
          setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
    void load();
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'job.updated') void load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [
    kind,
    offset,
    filter?.sessionId,
    filter?.targetKey,
    filter?.successfulOnly,
    filter?.selectedId,
  ]);
  return { items, total, error, selected };
}
