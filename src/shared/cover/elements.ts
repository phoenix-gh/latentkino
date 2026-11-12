/**
 * 封面元素规则：数值范围、系列与本集合并、组合清理、新元素默认值。
 */
import { randomId } from './id';
import type {
  CoverElement,
  CoverElementPatch,
  CoverImageElement,
  CoverTemplate,
  CoverTextElement,
  VideoCover,
} from './types';

export const COVER_LIMITS = {
  fontSize: [8, 400],
  scale: [0.1, 8],
  skew: [-60, 60],
  opacity: [0, 1],
  /** 图片宽（相对画面高）与文字最大宽度（相对画面宽）。 */
  width: [0.01, 5],
  maxWidth: [0.02, 2],
} as const;

function clamp(value: number, [min, max]: readonly [number, number], fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 把数值夹回允许范围；存储里的异常值（NaN、缺失）回落到默认。 */
export function clampElement<T extends CoverElement>(element: T): T {
  const base = {
    ...element,
    x: finite(element.x, 0.5),
    y: finite(element.y, 0.5),
    rotation: finite(element.rotation, 0),
    scaleX: clamp(element.scaleX, COVER_LIMITS.scale, 1),
    scaleY: clamp(element.scaleY, COVER_LIMITS.scale, 1),
    skewX: clamp(element.skewX, COVER_LIMITS.skew, 0),
    skewY: clamp(element.skewY, COVER_LIMITS.skew, 0),
  };
  if (base.kind === 'image') {
    return {
      ...base,
      opacity: clamp(base.opacity, COVER_LIMITS.opacity, 1),
      width: clamp(base.width, COVER_LIMITS.width, 0.3),
    } as T;
  }
  return {
    ...base,
    ...(base.maxWidth !== undefined
      ? { maxWidth: clamp(base.maxWidth, COVER_LIMITS.maxWidth, 0.76) }
      : {}),
    style: { ...base.style, fontSize: clamp(base.style.fontSize, COVER_LIMITS.fontSize, 96) },
  } as T;
}

type LimitedKey = 'scaleX' | 'scaleY' | 'skewX' | 'skewY' | 'opacity' | 'width' | 'maxWidth';

/** 修改里的数值夹回允许范围（拖动缩放、输入框都可能给出越界值，越界会让保存被拒）。 */
export function clampPatch(patch: CoverElementPatch): CoverElementPatch {
  const next: CoverElementPatch = { ...patch };
  const limits: [LimitedKey, readonly [number, number]][] = [
    ['scaleX', COVER_LIMITS.scale],
    ['scaleY', COVER_LIMITS.scale],
    ['skewX', COVER_LIMITS.skew],
    ['skewY', COVER_LIMITS.skew],
    ['opacity', COVER_LIMITS.opacity],
    ['width', COVER_LIMITS.width],
    ['maxWidth', COVER_LIMITS.maxWidth],
  ];
  for (const [key, range] of limits) {
    const value = next[key];
    if (typeof value === 'number') next[key] = clamp(value, range, range[0]);
  }
  if (next.style)
    next.style = {
      ...next.style,
      fontSize: clamp(next.style.fontSize, COVER_LIMITS.fontSize, 96),
    };
  return next;
}

/** 合并本集覆盖：null 表示本集去掉这个值。 */
function mergeOverride(element: CoverElement, override: CoverElementPatch): CoverElement {
  const merged: Record<string, unknown> = { ...element, ...override };
  for (const [key, value] of Object.entries(override)) if (value === null) delete merged[key];
  return merged as unknown as CoverElement;
}

export interface ResolvedCoverElement {
  element: CoverElement;
  scope: 'series' | 'episode';
  /** 系列元素在本集有单独调整。 */
  overridden: boolean;
}

/**
 * 实际要画的元素：系列元素在下（模板顺序）、本集元素在上；系列元素叠加本集覆盖；
 * 隐藏的不返回。指向已不存在元素的覆盖直接忽略。
 */
export function resolveCoverElements(
  template: CoverTemplate,
  cover: VideoCover,
): ResolvedCoverElement[] {
  const series = (template.elements ?? []).map((element): ResolvedCoverElement => {
    const override = cover.overrides?.[element.id];
    const merged = override ? mergeOverride(element, override) : element;
    return { element: clampElement(merged), scope: 'series', overridden: !!override };
  });
  const episode = (cover.elements ?? []).map((element): ResolvedCoverElement => ({
    element: clampElement(element),
    scope: 'episode',
    overridden: false,
  }));
  return [...series, ...episode].filter((item) => !item.element.hidden);
}

/**
 * 实际生效的组合：本集设置过（包括空列表）用本集的，否则用系列默认。
 * 去掉不存在、重复和已在前面组里出现的成员；不足两个成员的组不算组合。
 */
export function coverGroups(
  template: CoverTemplate,
  cover: VideoCover,
  existingIds: string[],
): string[][] {
  const stored = cover.groups ?? template.groups ?? [];
  const used = new Set<string>();
  const groups: string[][] = [];
  for (const group of stored) {
    const members = [...new Set(group)].filter((id) => existingIds.includes(id) && !used.has(id));
    // 只有成立的组才占用成员；被丢弃的组不影响后面的组。
    if (members.length < 2) continue;
    for (const id of members) used.add(id);
    groups.push(members);
  }
  return groups;
}

const ELEMENT_DEFAULTS = {
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  skewX: 0,
  skewY: 0,
};

/** 新建文字：白字黑描边、带阴影、居中，放在画面中央。 */
export function newTextElement(input: {
  text: string;
  font: string;
  x?: number;
  y?: number;
}): CoverTextElement {
  return {
    id: randomId(),
    kind: 'text',
    name: input.text.trim().slice(0, 20) || '文字',
    text: input.text,
    x: input.x ?? 0.5,
    y: input.y ?? 0.5,
    ...ELEMENT_DEFAULTS,
    style: {
      font: input.font,
      fontSize: 96,
      fill: '#FFFFFF',
      stroke: '#111111',
      strokeWidth: 0.08,
      shadow: true,
      align: 'center',
      lineHeight: 1.1,
    },
  };
}

/** 新建图片：放在画面中央，宽为画面高的 30%。 */
export function newImageElement(input: { fileId: string; name: string }): CoverImageElement {
  return {
    id: randomId(),
    kind: 'image',
    name: input.name || '图片',
    fileId: input.fileId,
    x: 0.5,
    y: 0.5,
    ...ELEMENT_DEFAULTS,
    width: 0.3,
    opacity: 1,
  };
}
