/** 版式：生图时画面留白的说明，以及“套用版式”时内置元素的摆放。 */
import { resolveCoverElements } from './elements';
import { switchCoverSceneLayout } from './scenes';
import { legacyRoleElements } from './migrate';
import type { CoverMeasure } from './text-layout';
import type {
  CoverElementPatch,
  CoverLayoutId,
  CoverTemplate,
  CoverTextElement,
  CoverTextRole,
  CoverTextStyle,
  VideoCover,
} from './types';
import type { LegacyTextStyle } from './legacy-layout';

const RESET_TRANSFORM = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

function legacyStyle(style: CoverTextStyle): LegacyTextStyle {
  return {
    font: style.font,
    ...(style.fontFileId ? { fontFileId: style.fontFileId } : {}),
    fill: style.fill,
    stroke: style.stroke,
    strokeRatio: style.strokeWidth,
    shadow: style.shadow,
  };
}

/**
 * 套用版式：按该版式把内置元素（品牌标题、副标题、等级角标、本集标题）摆回位置，
 * 旋转缩放斜切归零；系列元素的新位置记为本集调整，自加元素不动。
 * 位置按当前文字内容用旧版式算出，与迁移规则一致。
 */
export function applyLayoutPreset(input: {
  template: CoverTemplate;
  cover: VideoCover;
  layout: CoverLayoutId;
  measure: CoverMeasure;
}): VideoCover {
  const { template, cover, layout, measure } = input;
  const current = new Map<CoverTextRole, CoverTextElement>();
  for (const { element } of resolveCoverElements(template, { ...cover, overrides: {} }))
    if (element.kind === 'text' && element.role) current.set(element.role, element);
  const brand = current.get('brand');
  const subtitle = current.get('subtitle');
  const badge = current.get('badge');
  const headline = current.get('headline');
  const legacyLike: CoverTemplate = {
    ...template,
    brandText: brand?.text ?? '',
    subtitleText: subtitle?.text ?? '',
    badgeText: badge?.text ?? '',
    ...(brand ? { brandStyle: legacyStyle(brand.style) } : {}),
    ...(subtitle ? { subtitleStyle: legacyStyle(subtitle.style) } : {}),
    ...(headline ? { headlineStyle: legacyStyle(headline.style) } : {}),
    ...(badge
      ? {
          badgeFill: badge.background?.fill ?? template.badgeFill,
          badgeTextColor: badge.style.fill,
        }
      : {}),
    elementTransforms: undefined,
  };
  const placed = legacyRoleElements(legacyLike, { headline: cover.headline, layout }, measure);
  const position = (role: CoverTextRole, element: CoverTextElement) => {
    const target = placed[role];
    if (!target) return undefined;
    return {
      x: target.x,
      y: target.y,
      ...RESET_TRANSFORM,
      ...(target.maxWidth ? { maxWidth: target.maxWidth } : {}),
      style: { ...element.style, align: target.style.align },
    };
  };
  const overrides: Record<string, CoverElementPatch> = { ...cover.overrides };
  for (const element of template.elements ?? []) {
    if (element.kind !== 'text' || !element.role || element.role === 'headline') continue;
    const effective = resolveCoverElements(template, cover).find(
      (item) => item.element.id === element.id,
    )?.element as CoverTextElement | undefined;
    const patch = position(element.role, effective ?? element);
    if (patch) overrides[element.id] = { ...overrides[element.id], ...patch };
  }
  const elements = (cover.elements ?? []).map((element) => {
    if (element.kind !== 'text' || element.role !== 'headline') return element;
    const patch = position('headline', element);
    return patch ? { ...element, ...patch } : element;
  });
  return { ...switchCoverSceneLayout(cover, layout), elements, overrides };
}

export const COVER_LAYOUTS: Record<CoverLayoutId, { label: string; emptyArea: string }> = {
  bottom: {
    label: '底部横排',
    emptyArea: '画面下方三分之一保持简洁、没有重要内容，人物主体放在画面中上部',
  },
  left: {
    label: '左侧竖排',
    emptyArea: '画面左侧约一半保持简洁、没有重要内容，人物主体放在画面右半边',
  },
  right: {
    label: '右侧竖排',
    emptyArea: '画面右侧约一半保持简洁、没有重要内容，人物主体放在画面左半边',
  },
  top: {
    label: '顶部横排',
    emptyArea: '画面上方约一半保持简洁、没有重要内容，人物主体放在画面下半部分',
  },
};

/** 生图提示词：模板画面风格 + 本集画面 + 布局留白 + 不要文字。 */
export function coverImagePrompt(
  template: CoverTemplate,
  cover: Pick<VideoCover, 'scene' | 'layout'>,
): string {
  return [
    template.imageStyle.trim(),
    `画面：${cover.scene.trim()}`,
    `构图：横版 16:9，${COVER_LAYOUTS[cover.layout].emptyArea}。`,
    '画面中不要出现任何文字、字母、标志或水印。',
  ]
    .filter(Boolean)
    .join('\n');
}
