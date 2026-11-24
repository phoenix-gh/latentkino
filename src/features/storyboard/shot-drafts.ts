// 分镜段草稿与后台结果的合并：后台操作（生成提示词、采用图片等）完成后重新读取分镜，
// 本地仍在编辑的字段保留草稿，两边都改过同一字段时报冲突。
import type { BoardShot } from './types';

/** 新建分镜段默认有一个 5 秒镜头，工作台和外部 agent 使用同一初始结构。 */
export function newBoardShot(videoId: string, order: number, title: string): BoardShot {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    videoId,
    order,
    title,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    description: '',
    transition: '',
    ambience: '',
    seconds: 5,
    referenceVersionIds: [],
    active: true,
    shots: [{ id: crypto.randomUUID(), start: 0, end: 5, text: '' }],
  };
}

/** 后台结果只更新未被本地再次编辑的字段，避免覆盖其他分镜段的草稿。 */
export function mergeShotDrafts(
  fresh: BoardShot[],
  base: BoardShot[],
  local: BoardShot[],
): BoardShot[] {
  const baseById = new Map(base.map((shot) => [shot.id, shot]));
  const freshById = new Map(fresh.map((shot) => [shot.id, shot]));
  const localById = new Map(local.map((shot) => [shot.id, shot]));
  const localOrder = local.map((shot) => shot.id);
  const baseOrder = base.map((shot) => shot.id);
  const ordered =
    JSON.stringify(localOrder) === JSON.stringify(baseOrder)
      ? fresh.map((shot) => shot.id)
      : [
          ...localOrder,
          ...fresh
            .filter((shot) => !baseById.has(shot.id) && !localById.has(shot.id))
            .map((shot) => shot.id),
        ];
  const editableKeys = [
    'title',
    'description',
    'shots',
    'transition',
    'ambience',
    'seconds',
    'referenceVersionIds',
    'referenceRetention',
    'assetNames',
    'gridPrompt',
    'generationMode',
    // 段尾帧的提示词草稿只存在这里，和镜头关键帧（在 shots 里）一样需要保留。
    'lastFrame',
    // 剪辑用途和 B-roll 插入点在编辑区修改，随草稿保存。
    'roll',
    'sourceLine',
    'active',
  ] as const;
  return ordered
    .flatMap((id) => {
      const current = localById.get(id);
      const previous = baseById.get(id);
      const remote = freshById.get(id);
      if (!current) return previous ? [] : remote ? [remote] : [];
      if (!previous || !remote) return [current];
      const merged = { ...remote };
      for (const key of editableKeys) {
        if (JSON.stringify(current[key]) !== JSON.stringify(previous[key])) {
          if (
            JSON.stringify(remote[key]) !== JSON.stringify(previous[key]) &&
            JSON.stringify(remote[key]) !== JSON.stringify(current[key])
          )
            throw new Error('分镜内容已在其他操作中修改，请先核对当前草稿。');
          Object.assign(merged, { [key]: current[key] });
        }
      }
      return [merged];
    })
    .map((shot, order) => ({ ...shot, order }));
}
