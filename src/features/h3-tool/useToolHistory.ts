import { useEffect, useState } from 'react';
import { unwrap } from '../../renderer/ui';
import type { ToolHistoryItem } from './types';

/** 订阅现有任务更新，切页不影响后台执行；旧请求不能覆盖较新的历史结果。 */
export function useToolHistory(
  kind: 'h3-video' | 'h3-image' | 'h3-board' | 'speech' | 'music',
  offset = 0,
  filter?: {
    recordId?: string;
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
  const [loadedScope, setLoadedScope] = useState('');
  // 制作记录、分镜会话或目标切换后，旧范围的结果不能在新范围里短暂显示。
  const scope = [kind, filter?.recordId, filter?.sessionId, filter?.targetKey].join(':');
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
        setLoadedScope(scope);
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
  }, [kind, offset, filter?.successfulOnly, filter?.selectedId, scope]);
  return loadedScope === scope
    ? { items, total, error, selected }
    : { items: [], total: 0, error, selected: undefined };
}
