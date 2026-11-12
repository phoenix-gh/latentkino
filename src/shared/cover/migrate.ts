/**
 * 旧数据迁移：没有 elements 的模板和封面，按旧版式在 1920×1080 下算出每块的位置、字号和样式，
 * 生成对应的元素，打开后外观与旧版一致。
 *
 * - 品牌标题、副标题、等级角标是系列元素。旧版里品牌标题的位置随本集标题行数变化，
 *   所以模板按一行示例标题生成；每集迁移时位置与模板不同的系列元素记为本集调整。
 * - 本集标题是本集元素；旧的标题微调（headlineNudge）和元素变换折算进位置后丢弃。
 */
import { clampElement } from './elements';
import {
  defaultLegacyTemplate,
  legacyCoverLayout,
  type LegacyCoverTemplate,
  type LegacyTextStyle,
  type LegacyVideoCover,
} from './legacy-layout';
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

const FRAME = { width: 1920, height: 1080 };
/** 生成模板时用的示例标题（一行），决定品牌标题、副标题的系列默认位置。 */
const SAMPLE_HEADLINE = 'YOUR EPISODE TITLE';
/** 旧版式里文字区的宽度（相对画面宽）。 */
const REGION_WIDTH: Record<CoverLayoutId, number> = {
  bottom: 0.76,
  top: 0.76,
  left: 0.46,
  right: 0.46,
};
/** 判定“位置不同”的阈值（画面像素）。 */
const SAME_POSITION_PX = 0.5;

const ROLE_NAMES: Record<CoverTextRole, string> = {
  brand: '品牌标题',
  subtitle: '副标题',
  badge: '等级角标',
  headline: '本集标题',
};

/** 模板里的旧版排版字段，缺的用旧默认值补齐。 */
function legacyTemplateOf(template: CoverTemplate): LegacyCoverTemplate {
  return { ...defaultLegacyTemplate(''), ...template } as LegacyCoverTemplate;
}

function newStyle(
  style: LegacyTextStyle,
  fontSize: number,
  align: CoverTextStyle['align'],
): CoverTextStyle {
  return {
    font: style.font,
    ...(style.fontFileId ? { fontFileId: style.fontFileId } : {}),
    fontSize,
    fill: style.fill,
    stroke: style.stroke,
    strokeWidth: style.strokeRatio,
    shadow: style.shadow,
    align,
    lineHeight: 1.1,
  };
}

/**
 * 按旧版式算出内置元素：位置为旧盒中心加旧变换的平移，旋转缩放取旧变换，斜切为 0。
 * 只返回旧版式里实际画出来的角色（文字为空的不返回）。
 */
export function legacyRoleElements(
  template: CoverTemplate,
  cover: Pick<VideoCover, 'headline' | 'layout' | 'headlineNudge' | 'elementTransforms'>,
  measure: CoverMeasure,
): Partial<Record<CoverTextRole, CoverTextElement>> {
  const legacy = legacyTemplateOf(template);
  const layout = legacyCoverLayout({
    template: legacy,
    cover: cover as LegacyVideoCover,
    frame: FRAME,
    measure: (text, fontSize, style) => measure(text, fontSize, newStyle(style, fontSize, 'left')),
  });
  const regionWidth = REGION_WIDTH[cover.layout];
  const nudgeScale = Math.min(1.4, Math.max(0.6, cover.headlineNudge?.scale ?? 1));
  const result: Partial<Record<CoverTextRole, CoverTextElement>> = {};
  for (const text of layout.texts) {
    const placed = layout.elements[text.role];
    if (!placed) continue;
    const role = text.role;
    const base = {
      id: role,
      kind: 'text' as const,
      name: ROLE_NAMES[role],
      role,
      x:
        ((placed.box.left + placed.box.right) / 2 + placed.transform.x * FRAME.width) / FRAME.width,
      y:
        ((placed.box.top + placed.box.bottom) / 2 + placed.transform.y * FRAME.height) /
        FRAME.height,
      rotation: placed.transform.rotation,
      scaleX: placed.transform.scaleX,
      scaleY: placed.transform.scaleY,
      skewX: 0,
      skewY: 0,
    };
    if (role === 'badge' && layout.badge) {
      result.badge = {
        ...base,
        text: legacy.badgeText,
        style: {
          ...newStyle(legacy.brandStyle, text.fontSize, 'center'),
          fill: legacy.badgeTextColor,
          strokeWidth: 0,
          shadow: false,
        },
        background: {
          fill: legacy.badgeFill,
          radius: layout.badge.radius,
          padding: 0,
          minWidth: layout.badge.width,
          minHeight: layout.badge.height,
        },
      };
    } else if (role === 'headline') {
      result.headline = {
        ...base,
        text: '',
        // 本集标题记录缩小前的字号，改标题后仍按同样规则自动缩小。
        style: newStyle(legacy.headlineStyle, FRAME.height * 0.13 * nudgeScale, text.align),
        maxWidth: regionWidth,
        emphasisFill: legacy.headlineAccent,
      };
    } else {
      const style = role === 'brand' ? legacy.brandStyle : legacy.subtitleStyle;
      result[role] = {
        ...base,
        text: role === 'brand' ? legacy.brandText : legacy.subtitleText.trim(),
        style: newStyle(style, text.fontSize, text.align),
        maxWidth: regionWidth,
      };
    }
  }
  return result;
}

/** 模板迁移：已有 elements 时只把数值夹回范围。 */
export function migrateCoverTemplate(
  template: CoverTemplate,
  measure: CoverMeasure,
): CoverTemplate {
  if (template.elements) return { ...template, elements: template.elements.map(clampElement) };
  const roles = legacyRoleElements(
    template,
    { headline: { text: SAMPLE_HEADLINE, emphasis: [] }, layout: template.defaultLayout },
    measure,
  );
  const elements = (['brand', 'subtitle', 'badge'] as const).flatMap((role) =>
    roles[role] ? [roles[role]] : [],
  );
  return {
    ...template,
    elements,
    defaultFont: template.defaultFont ?? legacyTemplateOf(template).brandStyle.font,
  };
}

function positionDiffers(first: CoverTextElement, second: CoverTextElement) {
  return (
    Math.abs(first.x - second.x) * FRAME.width > SAME_POSITION_PX ||
    Math.abs(first.y - second.y) * FRAME.height > SAME_POSITION_PX ||
    first.rotation !== second.rotation ||
    first.scaleX !== second.scaleX ||
    first.scaleY !== second.scaleY
  );
}

/**
 * 封面迁移：生成本集标题元素；系列元素在本集的位置与模板不同时记为本集调整。
 * template 传迁移前的原始模板（迁移后的也可以，结果相同）。已有 elements 时只夹回范围。
 */
export function migrateVideoCover(
  cover: VideoCover,
  template: CoverTemplate,
  measure: CoverMeasure,
): VideoCover {
  if (cover.elements) return { ...cover, elements: cover.elements.map(clampElement) };
  const { headlineNudge: _nudge, elementTransforms: _transforms, ...rest } = cover;
  // 基准取旧版字段按模板规则算出的位置：模板已是元素格式、用户改过系列默认时，
  // 本集没单独调整过的系列元素不应被钉回旧位置。
  const series = migrateCoverTemplate({ ...template, elements: undefined }, measure).elements ?? [];
  const legacy = legacyRoleElements(template, cover, measure);
  // 标题为空时旧版式不画它，仍按示例标题给本集标题一个位置。
  const headline =
    legacy.headline ??
    legacyRoleElements(
      template,
      { ...cover, headline: { text: SAMPLE_HEADLINE, emphasis: [] } },
      measure,
    ).headline!;
  const overrides: Record<string, CoverElementPatch> = { ...cover.overrides };
  for (const element of series) {
    const episode = element.kind === 'text' && element.role ? legacy[element.role] : undefined;
    if (!episode || element.kind !== 'text' || !positionDiffers(element, episode)) continue;
    overrides[element.id] = {
      ...overrides[element.id],
      x: episode.x,
      y: episode.y,
      rotation: episode.rotation,
      scaleX: episode.scaleX,
      scaleY: episode.scaleY,
    };
  }
  return {
    ...rest,
    elements: [headline],
    ...(Object.keys(overrides).length ? { overrides } : {}),
  };
}
