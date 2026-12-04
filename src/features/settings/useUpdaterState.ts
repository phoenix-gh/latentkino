/**
 * 订阅主进程客户端更新状态；同时提供是否有待处理更新的统一判断，
 * 供侧栏徽标、设置页与更新详情弹窗复用。
 */
import { useEffect, useState } from 'react';
import type { UpdateSnapshot } from '../../shared/updater';

export function hasActionableUpdate(snapshot: UpdateSnapshot | null): boolean {
  if (!snapshot) return false;
  if (snapshot.status === 'downloaded') return true;
  if (
    snapshot.status === 'available' &&
    snapshot.availableVersion &&
    snapshot.availableVersion !== snapshot.skippedVersion
  ) {
    return true;
  }
  return false;
}

export function useUpdaterState(): UpdateSnapshot | null {
  const [snapshot, setSnapshot] = useState<UpdateSnapshot | null>(null);

  useEffect(() => {
    const api = window.studio?.updater;
    if (!api) return;
    let active = true;
    const unsubscribe = api.subscribe((next) => {
      if (active) setSnapshot(next);
    });
    void api
      .getState()
      .then((initial) => {
        if (active) setSnapshot(initial);
      })
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return snapshot;
}
