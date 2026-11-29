/**
 * 3:4 竖版独立封面方案与海报版式预设：
 * - 允许同一集视频为 3:4 竖版（视频号）保留独立的底图描述、标题、元素排版与顶部/底部暗化遮罩，
 *   不影响 16:9 横版封面；未开启独立方案时自动沿用 16:9 封面适配显示。
 * - 提供一键“海报风 3:4”预设：顶部小巧品牌标题、右上半透明金边胶囊角标、居中引题、
 *   大号无描边双色主标题与顶部柔和暗化渐变。
 */
import { resolveCoverElements } from './elements';
import { setCoverScene } from './scenes';
import type {
  CoverAspectRatio,
  CoverElement,
  CoverElementPatch,
  CoverPortraitVariant,
  CoverScrim,
  CoverTemplate,
  CoverTextBackground,
  CoverTextElement,
  VideoCover,
} from './types';

/** 胶囊细线半透明底块预设：对应电影海报右上角集数/等级标签风格。 */
export const PILL_BADGE_BACKGROUND: CoverTextBackground = {
  fill: '#000000',
  opacity: 0.45,
  borderColor: '#E5D5A8',
  borderWidth: 2,
  radius: 999,
  padding: 12,
  paddingX: 30,
};

/** 顶部柔和暗化渐变默认值。 */
export const DEFAULT_TOP_SCRIM: CoverScrim = {
  position: 'top',
  strength: 0.55,
  coverage: 0.42,
};

/** 根据当前预览比例解析正在编辑/渲染的封面内容（16:9 主方案或 3:4 独立方案）。 */
export function activeCoverForAspect(
  cover: VideoCover,
  aspectRatio: CoverAspectRatio,
): { cover: VideoCover; isNativePortrait: boolean } {
  if (aspectRatio !== '3:4' || !cover.portrait) {
    return { cover, isNativePortrait: false };
  }
  const portrait = cover.portrait;
  return {
    isNativePortrait: true,
    cover: {
      ...cover,
      scene: portrait.scene,
      scenesByLayout: portrait.scenesByLayout,
      characterNames: portrait.characterNames,
      headlines: portrait.headlines,
      headline: portrait.headline,
      layout: portrait.layout,
      elements: portrait.elements,
      overrides: portrait.overrides,
      groups: portrait.groups,
      scrim: portrait.scrim,
    },
  };
}

/** 把 3:4 独立方案里的局部修改写回 VideoCover.portrait，不动 16:9 主字段。 */
export function patchPortraitCover(
  cover: VideoCover,
  patch: Partial<CoverPortraitVariant>,
): VideoCover {
  const current = cover.portrait;
  if (!current) return cover;
  const merged: CoverPortraitVariant = {
    ...current,
    ...patch,
  };
  const withScene =
    patch.scene === undefined
      ? merged
      : {
          ...merged,
          ...setCoverScene(merged as unknown as VideoCover, patch.scene),
        };
  return {
    ...cover,
    portrait: {
      scene: withScene.scene,
      scenesByLayout: withScene.scenesByLayout,
      characterNames: withScene.characterNames,
      headlines: withScene.headlines,
      headline: withScene.headline,
      layout: withScene.layout,
      elements: withScene.elements,
      overrides: withScene.overrides,
      groups: withScene.groups,
      scrim: withScene.scrim,
    },
  };
}

/** 复制当前 16:9 封面内容作为 3:4 独立方案起点。 */
export function createPortraitVariantFromCover(cover: VideoCover): CoverPortraitVariant {
  return {
    scene: cover.scene,
    scenesByLayout: cover.scenesByLayout ? { ...cover.scenesByLayout } : undefined,
    characterNames: [...cover.characterNames],
    headlines: cover.headlines.map((item) => ({ ...item, emphasis: [...item.emphasis] })),
    headline: { text: cover.headline.text, emphasis: [...cover.headline.emphasis] },
    layout: cover.layout,
    elements: cover.elements ? structuredClone(cover.elements) : undefined,
    overrides: cover.overrides ? structuredClone(cover.overrides) : undefined,
    groups: cover.groups ? cover.groups.map((group) => [...group]) : undefined,
    scrim: cover.scrim ? { ...cover.scrim } : undefined,
  };
}

/**
 * 构建 3:4 电影海报风独立排版：
 * 顶部居中克制品牌与引题、右上半透明金边胶囊角标、大号无描边双色主标题、顶部柔和暗化渐变。
 */
export function createPortraitPosterVariant(
  template: CoverTemplate,
  cover: VideoCover,
): CoverPortraitVariant {
  const base = createPortraitVariantFromCover(cover);
  const resolved = resolveCoverElements(template, cover);
  const resolvedByRole = new Map<string, CoverTextElement>();
  for (const { element } of resolved) {
    if (element.kind === 'text' && element.role) {
      resolvedByRole.set(element.role, element);
    }
  }
  const overrides: Record<string, CoverElementPatch> = { ...(base.overrides ?? {}) };
  const brand = resolvedByRole.get('brand');
  const subtitle = resolvedByRole.get('subtitle');
  const badge = resolvedByRole.get('badge');
  const fallbackFont = template.defaultFont ?? 'Arial Black';

  if (brand) {
    overrides[brand.id] = {
      ...overrides[brand.id],
      hidden: false,
      x: 0.5,
      y: 0.055,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      maxWidth: 0.62,
      style: {
        ...brand.style,
        fontSize: 64,
        fill: '#FFFFFF',
        strokeWidth: 0,
        shadow: true,
        align: 'center',
        lineHeight: 1.15,
      },
    };
  }
  if (badge) {
    overrides[badge.id] = {
      ...overrides[badge.id],
      hidden: false,
      x: 0.82,
      y: 0.068,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      style: {
        ...badge.style,
        fontSize: 44,
        fill: '#F7E7B4',
        strokeWidth: 0,
        shadow: false,
        align: 'center',
        lineHeight: 1.1,
      },
      background: { ...PILL_BADGE_BACKGROUND },
    };
  }
  if (subtitle) {
    overrides[subtitle.id] = {
      ...overrides[subtitle.id],
      hidden: false,
      x: 0.5,
      y: 0.125,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      maxWidth: 0.86,
      style: {
        ...subtitle.style,
        fontSize: 66,
        fill: '#FFFDF5',
        strokeWidth: 0,
        shadow: true,
        align: 'center',
        lineHeight: 1.15,
      },
    };
  }
  const elements: CoverElement[] = (base.elements ?? []).map((element) => {
    if (element.kind !== 'text' || element.role !== 'headline') return element;
    return {
      ...element,
      hidden: false,
      x: 0.5,
      y: 0.215,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      maxWidth: 0.9,
      emphasisFill: '#FFE45E',
      style: {
        ...element.style,
        font: element.style.font || fallbackFont,
        fontSize: 196,
        fill: '#FFFDF5',
        strokeWidth: 0,
        shadow: true,
        align: 'center',
        lineHeight: 1.12,
      },
    };
  });

  return {
    ...base,
    layout: 'top',
    scene: base.scenesByLayout?.top ?? base.scene,
    scenesByLayout: {
      ...base.scenesByLayout,
      top: base.scenesByLayout?.top ?? base.scene,
    },
    elements,
    overrides,
    scrim: { ...DEFAULT_TOP_SCRIM },
  };
}
