/**
 * 封面编辑操作：全部是纯函数，不修改入参，返回新的封面或模板。
 *
 * - 本集元素直接改封面；系列元素在本集的修改写进 cover.overrides，不动模板。
 * - 系列层面的操作（设为系列默认、移到系列、从系列删除）返回新的模板和封面，
 *   由页面写入后台；它们不进撤销历史。
 */
import {
  clampPatch,
  coverGroups,
  randomId,
  resolveCoverElements,
  type CoverElement,
  type CoverElementPatch,
  type CoverTemplate,
  type VideoCover,
} from '../../shared/cover';

export interface EditorDocs {
  template: CoverTemplate;
  cover: VideoCover;
}

/** 复制出的元素相对原元素的错位（相对画面宽高）。 */
const DUPLICATE_OFFSET = 0.02;

export function elementScope(docs: EditorDocs, id: string): 'series' | 'episode' | undefined {
  if (docs.cover.elements?.some((element) => element.id === id)) return 'episode';
  if (docs.template.elements?.some((element) => element.id === id)) return 'series';
  return undefined;
}

/** 包含隐藏元素在内的生效状态（系列元素叠加本集覆盖）。 */
function effectiveElement(docs: EditorDocs, id: string): CoverElement | undefined {
  const episode = docs.cover.elements?.find((element) => element.id === id);
  if (episode) return episode;
  const series = docs.template.elements?.find((element) => element.id === id);
  if (!series) return undefined;
  return { ...series, ...docs.cover.overrides?.[id] } as CoverElement;
}

function allIds(docs: EditorDocs) {
  return [...(docs.template.elements ?? []), ...(docs.cover.elements ?? [])].map(
    (element) => element.id,
  );
}

function withoutMembers(groups: string[][] | undefined, ids: string[]) {
  if (!groups) return undefined;
  return groups
    .map((group) => group.filter((id) => !ids.includes(id)))
    .filter((group) => group.length >= 2);
}

function withoutOverrides(overrides: VideoCover['overrides'], ids: string[]) {
  if (!overrides) return undefined;
  const rest = Object.fromEntries(Object.entries(overrides).filter(([id]) => !ids.includes(id)));
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * 改元素：本集元素直接改；系列元素合并进本集覆盖。数值先夹回允许范围。
 * 系列元素的某个值改成 undefined：模板里有这个值时记 null（本集去掉它），否则从覆盖里删掉；
 * 覆盖删空后整条去掉，元素回到“未调整”。
 */
export function patchElement(docs: EditorDocs, id: string, patch: CoverElementPatch): VideoCover {
  const { cover } = docs;
  const safe = clampPatch(patch);
  if (elementScope(docs, id) === 'episode')
    return {
      ...cover,
      elements: cover.elements!.map((element) => {
        if (element.id !== id) return element;
        const merged: Record<string, unknown> = { ...element, ...safe };
        for (const [key, value] of Object.entries(safe))
          if (value === undefined || value === null) delete merged[key];
        return merged as unknown as CoverElement;
      }),
    };
  if (elementScope(docs, id) !== 'series') return cover;
  const base = docs.template.elements!.find((element) => element.id === id) as unknown as Record<
    string,
    unknown
  >;
  const override: Record<string, unknown> = { ...cover.overrides?.[id], ...safe };
  for (const [key, value] of Object.entries(safe)) {
    if (value !== undefined) continue;
    if (base[key] !== undefined) override[key] = null;
    else delete override[key];
  }
  const overrides: Record<string, CoverElementPatch> = { ...cover.overrides };
  if (Object.keys(override).length) overrides[id] = override as CoverElementPatch;
  else delete overrides[id];
  return { ...cover, overrides: Object.keys(overrides).length ? overrides : undefined };
}

/** 新元素放在本集最上层。 */
export function addEpisodeElement(cover: VideoCover, element: CoverElement): VideoCover {
  return { ...cover, elements: [...(cover.elements ?? []), element] };
}

/** 复制选中元素（按生效状态）到本集，错开一点位置。 */
export function duplicateElements(
  docs: EditorDocs,
  ids: string[],
): { cover: VideoCover; newIds: string[] } {
  const copies = ids.flatMap((id) => {
    const source = effectiveElement(docs, id);
    if (!source) return [];
    const { role: _role, ...rest } = source as CoverElement & { role?: string };
    return [
      {
        ...rest,
        id: randomId(),
        name: `${source.name} 副本`,
        hidden: undefined,
        x: source.x + DUPLICATE_OFFSET,
        y: source.y + DUPLICATE_OFFSET,
      } as CoverElement,
    ];
  });
  return {
    cover: { ...docs.cover, elements: [...(docs.cover.elements ?? []), ...copies] },
    newIds: copies.map((copy) => copy.id),
  };
}

/** 删除本集元素，同时移出组合。 */
export function removeEpisodeElements(cover: VideoCover, ids: string[]): VideoCover {
  return {
    ...cover,
    elements: (cover.elements ?? []).filter((element) => !ids.includes(element.id)),
    ...(cover.groups ? { groups: withoutMembers(cover.groups, ids) } : {}),
  };
}

/** 删除本集元素，但本集标题只隐藏：它绑定本集标题内容，删了无法再加回来。 */
export function removeOrHideEpisodeElements(cover: VideoCover, ids: string[]): VideoCover {
  const headlineIds = (cover.elements ?? [])
    .filter(
      (element) =>
        ids.includes(element.id) && element.kind === 'text' && element.role === 'headline',
    )
    .map((element) => element.id);
  const removed = removeEpisodeElements(
    cover,
    ids.filter((id) => !headlineIds.includes(id)),
  );
  return {
    ...removed,
    elements: removed.elements!.map((element) =>
      headlineIds.includes(element.id) ? { ...element, hidden: true } : element,
    ),
  };
}

/** 系列元素只在本集隐藏。 */
export function hideSeriesElements(cover: VideoCover, ids: string[]): VideoCover {
  const overrides = { ...cover.overrides };
  for (const id of ids) overrides[id] = { ...overrides[id], hidden: true };
  return { ...cover, overrides };
}

function moveInList(list: CoverElement[], id: string, index: number) {
  const from = list.findIndex((element) => element.id === id);
  if (from < 0) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, moved);
  return next;
}

/** 移到本层（系列或本集）内的指定位置；index 越界时夹到本层两端。 */
export function moveElementTo(docs: EditorDocs, id: string, index: number): EditorDocs {
  const scope = elementScope(docs, id);
  if (scope === 'episode')
    return {
      ...docs,
      cover: { ...docs.cover, elements: moveInList(docs.cover.elements!, id, index) },
    };
  if (scope === 'series')
    return {
      ...docs,
      template: { ...docs.template, elements: moveInList(docs.template.elements!, id, index) },
    };
  return docs;
}

/** 上移（往上层）或下移一层，只在本层内。 */
export function reorderElement(docs: EditorDocs, id: string, direction: 'up' | 'down'): EditorDocs {
  const scope = elementScope(docs, id);
  const list = scope === 'episode' ? docs.cover.elements! : (docs.template.elements ?? []);
  const current = list.findIndex((element) => element.id === id);
  if (current < 0) return docs;
  return moveElementTo(docs, id, current + (direction === 'up' ? 1 : -1));
}

export function resetOverrides(cover: VideoCover, ids: string[]): VideoCover {
  return { ...cover, overrides: withoutOverrides(cover.overrides, ids) };
}

/** 把选中元素组成一组；它们原来所在的组拆掉，剩下不足两个成员的组也随之取消。 */
export function groupElements(docs: EditorDocs, ids: string[]): VideoCover {
  const existing = allIds(docs);
  const ordered = resolveCoverElements(docs.template, { ...docs.cover, overrides: {} })
    .map((item) => item.element.id)
    .filter((id) => ids.includes(id));
  if (ordered.length < 2) return docs.cover;
  const rest = withoutMembers(coverGroups(docs.template, docs.cover, existing), ordered) ?? [];
  return { ...docs.cover, groups: [...rest, ordered] };
}

/** 取消包含这些元素的组合。 */
export function ungroupElements(docs: EditorDocs, ids: string[]): VideoCover {
  const groups = coverGroups(docs.template, docs.cover, allIds(docs));
  return { ...docs.cover, groups: groups.filter((group) => !group.some((id) => ids.includes(id))) };
}

/**
 * 把系列元素在本集的样子写进模板，其他集没单独调整过的也跟着变；
 * 现在生效的组合一并成为系列默认。本集对它们的覆盖和单独的组合随之去掉。
 */
export function saveAsSeriesDefault(docs: EditorDocs, ids: string[]): EditorDocs {
  const groups = coverGroups(docs.template, docs.cover, allIds(docs));
  const seriesIds = ids.filter((id) => elementScope(docs, id) === 'series');
  const elements = (docs.template.elements ?? []).map((element) => {
    if (!seriesIds.includes(element.id)) return element;
    const { hidden: _hidden, ...override } = docs.cover.overrides?.[element.id] ?? {};
    return { ...element, ...override } as CoverElement;
  });
  return {
    template: { ...docs.template, elements, groups },
    cover: {
      ...docs.cover,
      overrides: withoutOverrides(docs.cover.overrides, seriesIds),
      groups: undefined,
    },
  };
}

/** 本集元素移到系列模板末尾（最上层）；本集标题绑定本集内容，不能移。 */
export function moveToSeries(docs: EditorDocs, ids: string[]): EditorDocs {
  const moving = (docs.cover.elements ?? []).filter(
    (element) =>
      ids.includes(element.id) && !(element.kind === 'text' && element.role === 'headline'),
  );
  if (!moving.length) return docs;
  const movingIds = moving.map((element) => element.id);
  return {
    template: { ...docs.template, elements: [...(docs.template.elements ?? []), ...moving] },
    cover: {
      ...docs.cover,
      elements: docs.cover.elements!.filter((element) => !movingIds.includes(element.id)),
    },
  };
}

/** 把系列元素的生效状态复制成本集元素，并在本集隐藏原系列元素，之后只改本集这份。 */
export function copyToEpisode(docs: EditorDocs, ids: string[]): VideoCover {
  const seriesIds = ids.filter((id) => elementScope(docs, id) === 'series');
  const copies = seriesIds.map((id) => {
    const { hidden: _hidden, ...source } = effectiveElement(docs, id)!;
    return { ...source, id: randomId() } as CoverElement;
  });
  return hideSeriesElements(
    { ...docs.cover, elements: [...(docs.cover.elements ?? []), ...copies] },
    seriesIds,
  );
}

/** 从系列模板删除（影响所有集），并清掉本集里对它的覆盖和组合。 */
export function deleteFromSeries(docs: EditorDocs, ids: string[]): EditorDocs {
  return {
    template: {
      ...docs.template,
      elements: (docs.template.elements ?? []).filter((element) => !ids.includes(element.id)),
      groups: withoutMembers(docs.template.groups, ids),
    },
    cover: {
      ...docs.cover,
      overrides: withoutOverrides(docs.cover.overrides, ids),
      ...(docs.cover.groups ? { groups: withoutMembers(docs.cover.groups, ids) } : {}),
    },
  };
}
