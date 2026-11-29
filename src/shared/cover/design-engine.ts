/**
 * LLM 封面排版落位引擎（Deterministic Layout Solver）：
 * - LLM 负责创意与结构化决策（画幅构图描述、版式骨架、视觉风格、每层文字内容、强调词/字、配色、暗化遮罩、平台合规文案）；
 * - 本模块负责把决策稳定换算为不重叠、不越界、间距协调且 100% 可编辑的画布元素。
 */
import { resolveCoverElements } from './elements';
import { headlineWords, normalizeHeadline } from './headline';
import { PILL_BADGE_BACKGROUND } from './portrait';
import type {
  CoverAiDesign,
  CoverAspectRatio,
  CoverDesignStyle,
  CoverElement,
  CoverElementPatch,
  CoverHeadline,
  CoverLayoutId,
  CoverPlatformPlan,
  CoverScrim,
  CoverTemplate,
  CoverTextElement,
  CoverTextStyle,
  VideoCover,
} from './types';

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function validHex(value: string | undefined, fallback: string): string {
  return value && HEX_COLOR.test(value.trim()) ? value.trim() : fallback;
}

/**
 * 解析强调片段：同时支持 LLM 给出的下标数组和 emphasisTexts 子串（中文按字定位，避免 LLM 数错下标）。
 */
export function resolveHeadlineEmphasis(
  text: string,
  emphasis: number[] = [],
  emphasisTexts?: string[],
): CoverHeadline {
  const tokens = headlineWords(text);
  const indices = new Set<number>(
    emphasis.filter((index) => Number.isInteger(index) && index >= 0 && index < tokens.length),
  );
  if (emphasisTexts?.length && tokens.length) {
    for (const phrase of emphasisTexts) {
      const phraseTokens = headlineWords(phrase);
      if (!phraseTokens.length) continue;
      for (let start = 0; start <= tokens.length - phraseTokens.length; start += 1) {
        const matched = phraseTokens.every(
          (token, offset) => tokens[start + offset].toLowerCase() === token.toLowerCase(),
        );
        if (matched) {
          for (let offset = 0; offset < phraseTokens.length; offset += 1) {
            indices.add(start + offset);
          }
        }
      }
    }
  }
  return normalizeHeadline({ text, emphasis: [...indices] });
}

interface RolePlacement {
  brand: {
    x: number;
    y: number;
    fontSize: number;
    maxWidth: number;
    align: CoverTextStyle['align'];
  };
  subtitle: {
    x: number;
    y: number;
    fontSize: number;
    maxWidth: number;
    align: CoverTextStyle['align'];
  };
  headline: {
    x: number;
    y: number;
    fontSize: number;
    maxWidth: number;
    align: CoverTextStyle['align'];
  };
  badge: { x: number; y: number; fontSize: number };
}

/** 根据画幅与版式骨架给出不重叠、避开平台 UI 遮挡区的安全坐标与基准字号。 */
function computeRolePlacements(
  aspectRatio: CoverAspectRatio,
  layout: CoverLayoutId,
  style: CoverDesignStyle,
): RolePlacement {
  const isPoster = style === 'poster' || style === 'minimal';
  const isTall = aspectRatio === '9:16';
  const isPortrait = aspectRatio === '3:4' || isTall;

  if (isPortrait) {
    // 9:16 抖音需避开顶部状态栏（~9%）与底部 22% 字幕/按钮区。
    const topShift = isTall ? 0.05 : 0;
    const bottomShift = isTall ? -0.14 : 0;
    if (layout === 'top') {
      return {
        brand: {
          x: 0.5,
          y: 0.055 + topShift,
          fontSize: isPoster ? 62 : 92,
          maxWidth: 0.6,
          align: 'center',
        },
        badge: { x: 0.83, y: 0.068 + topShift, fontSize: isPoster ? 44 : 52 },
        subtitle: {
          x: 0.5,
          y: 0.125 + topShift,
          fontSize: isPoster ? 66 : 64,
          maxWidth: 0.84,
          align: 'center',
        },
        headline: {
          x: 0.5,
          y: 0.22 + topShift,
          fontSize: style === 'minimal' ? 168 : 196,
          maxWidth: 0.9,
          align: 'center',
        },
      };
    }
    if (layout === 'left' || layout === 'right') {
      const x = layout === 'left' ? 0.34 : 0.66;
      const align = layout === 'left' ? 'left' : 'right';
      return {
        brand: {
          x,
          y: 0.68 + bottomShift,
          fontSize: isPoster ? 66 : 96,
          maxWidth: 0.58,
          align,
        },
        badge: { x: layout === 'left' ? 0.84 : 0.16, y: 0.068 + topShift, fontSize: 44 },
        subtitle: {
          x,
          y: 0.745 + bottomShift,
          fontSize: 60,
          maxWidth: 0.58,
          align,
        },
        headline: {
          x,
          y: 0.845 + bottomShift,
          fontSize: 168,
          maxWidth: 0.62,
          align,
        },
      };
    }
    // 竖版 bottom
    return {
      brand: {
        x: 0.5,
        y: 0.055 + topShift,
        fontSize: isPoster ? 62 : 86,
        maxWidth: 0.6,
        align: 'center',
      },
      badge: { x: 0.83, y: 0.068 + topShift, fontSize: isPoster ? 44 : 52 },
      subtitle: {
        x: 0.5,
        y: 0.76 + bottomShift,
        fontSize: 64,
        maxWidth: 0.84,
        align: 'center',
      },
      headline: {
        x: 0.5,
        y: 0.86 + bottomShift,
        fontSize: style === 'minimal' ? 168 : 192,
        maxWidth: 0.9,
        align: 'center',
      },
    };
  }

  // 16:9 / 4:3 横版：避开右下角平台时长区，4:3 靠中更稳。
  const centerX = aspectRatio === '4:3' ? 0.46 : 0.44;
  if (layout === 'top') {
    return {
      brand: {
        x: centerX,
        y: 0.11,
        fontSize: isPoster ? 68 : 112,
        maxWidth: 0.72,
        align: 'center',
      },
      badge: { x: 0.9, y: 0.11, fontSize: isPoster ? 42 : 52 },
      subtitle: { x: centerX, y: 0.2, fontSize: 56, maxWidth: 0.74, align: 'center' },
      headline: {
        x: centerX,
        y: 0.34,
        fontSize: style === 'minimal' ? 132 : 148,
        maxWidth: 0.78,
        align: 'center',
      },
    };
  }
  if (layout === 'left') {
    return {
      brand: { x: 0.27, y: 0.36, fontSize: isPoster ? 72 : 118, maxWidth: 0.46, align: 'left' },
      badge: { x: 0.9, y: 0.11, fontSize: isPoster ? 42 : 52 },
      subtitle: { x: 0.27, y: 0.23, fontSize: 54, maxWidth: 0.46, align: 'left' },
      headline: { x: 0.27, y: 0.74, fontSize: 138, maxWidth: 0.46, align: 'left' },
    };
  }
  if (layout === 'right') {
    return {
      brand: { x: 0.73, y: 0.34, fontSize: isPoster ? 72 : 118, maxWidth: 0.46, align: 'left' },
      badge: { x: 0.1, y: 0.11, fontSize: isPoster ? 42 : 52 },
      subtitle: { x: 0.73, y: 0.21, fontSize: 54, maxWidth: 0.46, align: 'left' },
      headline: { x: 0.73, y: 0.68, fontSize: 138, maxWidth: 0.46, align: 'left' },
    };
  }
  // 横版 bottom
  return {
    brand: { x: centerX, y: 0.62, fontSize: isPoster ? 82 : 138, maxWidth: 0.76, align: 'center' },
    badge: { x: 0.9, y: 0.11, fontSize: isPoster ? 42 : 52 },
    subtitle: { x: centerX, y: 0.51, fontSize: 56, maxWidth: 0.76, align: 'center' },
    headline: {
      x: centerX,
      y: 0.82,
      fontSize: style === 'minimal' ? 132 : 144,
      maxWidth: 0.78,
      align: 'center',
    },
  };
}

function defaultScrimFor(layout: CoverLayoutId, style: CoverDesignStyle): CoverScrim {
  if (style === 'impact') {
    return { position: 'none', strength: 0, coverage: 0.42 };
  }
  const strength = style === 'minimal' ? 0.38 : 0.55;
  if (layout === 'top') return { position: 'top', strength, coverage: 0.42 };
  if (layout === 'bottom') return { position: 'bottom', strength, coverage: 0.42 };
  return { position: 'both', strength: strength * 0.75, coverage: 0.35 };
}

function stylePalette(style: CoverDesignStyle, palette?: CoverAiDesign['typography']['palette']) {
  if (style === 'impact') {
    return {
      brandFill: '#FFFFFF',
      subtitleFill: validHex(palette?.subtitleFill, '#5CE1E6'),
      headlineFill: validHex(palette?.headlineFill, '#FFE135'),
      emphasisFill: validHex(palette?.emphasisFill, '#5CE1E6'),
      badgeFill: validHex(palette?.badgeFill, '#A855F7'),
      badgeText: validHex(palette?.badgeText, '#FFFFFF'),
      strokeWidth: 0.12,
      subtitleStrokeWidth: 0.08,
    };
  }
  if (style === 'minimal') {
    return {
      brandFill: '#FFFFFF',
      subtitleFill: validHex(palette?.subtitleFill, '#F5F5F4'),
      headlineFill: validHex(palette?.headlineFill, '#FFFFFF'),
      emphasisFill: validHex(palette?.emphasisFill, '#FDE047'),
      badgeFill: validHex(palette?.badgeFill, '#111111'),
      badgeText: validHex(palette?.badgeText, '#FFFFFF'),
      strokeWidth: 0,
      subtitleStrokeWidth: 0,
    };
  }
  // poster（电影海报风）
  return {
    brandFill: '#FFFFFF',
    subtitleFill: validHex(palette?.subtitleFill, '#FFFDF5'),
    headlineFill: validHex(palette?.headlineFill, '#FFFDF5'),
    emphasisFill: validHex(palette?.emphasisFill, '#FFE45E'),
    badgeFill: validHex(palette?.badgeFill, '#000000'),
    badgeText: validHex(palette?.badgeText, '#F7E7B4'),
    strokeWidth: 0,
    subtitleStrokeWidth: 0,
  };
}

/**
 * 将风格与版式直接应用到当前平台方案（用户点击风格胶囊或版式按钮时调用），
 * 保留现有文字内容与用户自定义字体。
 */
export function applyStyleToPlatformPlan(input: {
  template: CoverTemplate;
  plan: CoverPlatformPlan;
  style?: CoverDesignStyle;
  layout?: CoverLayoutId;
  aspectRatio?: CoverAspectRatio;
  palette?: CoverAiDesign['typography']['palette'];
  texts?: { brandText?: string; subtitleText?: string; badgeText?: string };
  scrim?: CoverScrim;
}): CoverPlatformPlan {
  const style = input.style ?? input.plan.style;
  const layout = input.layout ?? input.plan.layout;
  const aspectRatio = input.aspectRatio ?? input.plan.aspectRatio;
  const placements = computeRolePlacements(aspectRatio, layout, style);
  const colors = stylePalette(style, input.palette);
  const scrim = input.scrim ?? defaultScrimFor(layout, style);

  const syntheticCover = {
    ...input.plan,
    elements: input.plan.elements,
    overrides: input.plan.overrides,
  } as unknown as VideoCover;
  const resolved = resolveCoverElements(input.template, syntheticCover);
  const byRole = new Map<string, CoverTextElement>();
  for (const { element } of resolved) {
    if (element.kind === 'text' && element.role) byRole.set(element.role, element);
  }
  const fallbackFont = input.template.defaultFont ?? 'Arial Black';
  const overrides: Record<string, CoverElementPatch> = { ...(input.plan.overrides ?? {}) };

  const brand = byRole.get('brand');
  if (brand) {
    const nextText = input.texts?.brandText;
    const hidden = nextText !== undefined ? !nextText.trim() : false;
    overrides[brand.id] = {
      ...overrides[brand.id],
      hidden,
      ...(nextText !== undefined ? { text: nextText } : {}),
      x: placements.brand.x,
      y: placements.brand.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      maxWidth: placements.brand.maxWidth,
      style: {
        ...brand.style,
        fontSize: placements.brand.fontSize,
        fill: colors.brandFill,
        stroke: '#111111',
        strokeWidth: colors.strokeWidth,
        shadow: true,
        align: placements.brand.align,
        lineHeight: 1.15,
      },
    };
  }

  const subtitle = byRole.get('subtitle');
  if (subtitle) {
    const nextText = input.texts?.subtitleText;
    const hidden = nextText !== undefined ? !nextText.trim() : false;
    overrides[subtitle.id] = {
      ...overrides[subtitle.id],
      hidden,
      ...(nextText !== undefined ? { text: nextText } : {}),
      x: placements.subtitle.x,
      y: placements.subtitle.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      maxWidth: placements.subtitle.maxWidth,
      style: {
        ...subtitle.style,
        fontSize: placements.subtitle.fontSize,
        fill: colors.subtitleFill,
        stroke: style === 'impact' ? '#0B2A4A' : '#111111',
        strokeWidth: colors.subtitleStrokeWidth,
        shadow: true,
        align: placements.subtitle.align,
        lineHeight: 1.15,
      },
    };
  }

  const badge = byRole.get('badge');
  if (badge) {
    const nextText = input.texts?.badgeText;
    const hidden = nextText !== undefined ? !nextText.trim() : false;
    const badgeBackground =
      style === 'impact'
        ? {
            fill: colors.badgeFill,
            opacity: 1,
            borderWidth: 0,
            radius: 26,
            padding: 18,
            paddingX: 28,
          }
        : {
            ...PILL_BADGE_BACKGROUND,
            fill: colors.badgeFill,
            borderColor: style === 'minimal' ? 'rgba(255,255,255,0.45)' : '#E5D5A8',
            borderWidth: style === 'minimal' ? 1.5 : 2,
          };
    overrides[badge.id] = {
      ...overrides[badge.id],
      hidden,
      ...(nextText !== undefined ? { text: nextText } : {}),
      x: placements.badge.x,
      y: placements.badge.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
      style: {
        ...badge.style,
        fontSize: placements.badge.fontSize,
        fill: colors.badgeText,
        strokeWidth: 0,
        shadow: false,
        align: 'center',
        lineHeight: 1.1,
      },
      background: badgeBackground,
    };
  }

  const existingElements = input.plan.elements ?? [];
  const hasHeadline = existingElements.some(
    (element) => element.kind === 'text' && element.role === 'headline',
  );
  const headlineBase: CoverTextElement = {
    id: 'headline',
    kind: 'text',
    name: '本集标题',
    role: 'headline',
    text: '',
    x: placements.headline.x,
    y: placements.headline.y,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    skewX: 0,
    skewY: 0,
    maxWidth: placements.headline.maxWidth,
    emphasisFill: colors.emphasisFill,
    style: {
      font: fallbackFont,
      fontSize: placements.headline.fontSize,
      fill: colors.headlineFill,
      stroke: '#111111',
      strokeWidth: colors.strokeWidth,
      shadow: true,
      align: placements.headline.align,
      lineHeight: 1.12,
    },
  };
  const elements: CoverElement[] = hasHeadline
    ? existingElements.map((element) => {
        if (element.kind !== 'text' || element.role !== 'headline') return element;
        return {
          ...element,
          hidden: false,
          x: placements.headline.x,
          y: placements.headline.y,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          skewX: 0,
          skewY: 0,
          maxWidth: placements.headline.maxWidth,
          emphasisFill: colors.emphasisFill,
          style: {
            ...element.style,
            fontSize: placements.headline.fontSize,
            fill: colors.headlineFill,
            stroke: '#111111',
            strokeWidth: colors.strokeWidth,
            shadow: true,
            align: placements.headline.align,
            lineHeight: 1.12,
          },
        };
      })
    : [headlineBase, ...existingElements];

  return {
    ...input.plan,
    aspectRatio,
    style,
    layout,
    elements,
    overrides,
    scrim: scrim.position === 'none' ? undefined : scrim,
  };
}

function headlineEmphasisText(headline: CoverHeadline): string {
  const tokens = headlineWords(headline.text);
  if (!tokens.length || !headline.emphasis.length) return '';
  const selected = headline.emphasis
    .filter((index) => index >= 0 && index < tokens.length)
    .map((index) => tokens[index]);
  if (!selected.length) return '';
  // 中文单字直接拼回连续词组；英文词之间保留空格。
  const hasCjk = /[\u4e00-\u9fff]/.test(selected.join(''));
  return selected.join(hasCjk ? '' : ' ');
}

/** 将 LLM 输出的完整平台设计蓝图一次性落位到平台方案（同步填充纯 AI 海报文字清单与视觉指导）。 */
export function applyCoverAiDesign(input: {
  template: CoverTemplate;
  plan: CoverPlatformPlan;
  design: CoverAiDesign;
  scope?: 'all' | 'layout' | 'publish';
}): CoverPlatformPlan {
  const { template, plan, design } = input;
  const scope = input.scope ?? 'all';
  if (scope === 'publish') {
    return {
      ...plan,
      publishTitle: design.publish.title,
      publishDescription: design.publish.description,
    };
  }
  const styled = applyStyleToPlatformPlan({
    template,
    plan,
    style: design.style,
    layout: design.layout,
    palette: design.typography.palette,
    texts: {
      brandText: design.typography.brandText,
      subtitleText: design.typography.subtitleText,
      badgeText: design.typography.badgeText,
    },
    scrim: design.scrim,
  });
  const normalizedHeadline = normalizeHeadline(design.typography.headline);
  const posterTexts = {
    brand: design.typography.brandText?.trim() ?? plan.posterTexts?.brand ?? '',
    subtitle: design.typography.subtitleText?.trim() ?? plan.posterTexts?.subtitle ?? '',
    badge: design.typography.badgeText?.trim() ?? plan.posterTexts?.badge ?? '',
    headline: normalizedHeadline.text,
    emphasis: headlineEmphasisText(normalizedHeadline),
  };
  const baseWithHeadline: CoverPlatformPlan = {
    ...styled,
    posterTexts,
    visualStyle: design.visualStyle?.trim() || plan.visualStyle,
    headline: normalizedHeadline,
    headlines: design.typography.headlines.map(normalizeHeadline),
  };
  if (scope === 'layout') {
    return {
      ...baseWithHeadline,
      ...(design.imagePrompt?.trim() ? { imagePrompt: design.imagePrompt.trim() } : {}),
      characterNames: design.characters.length
        ? design.characters.slice(0, 3)
        : plan.characterNames,
    };
  }
  return {
    ...baseWithHeadline,
    ...(design.imagePrompt?.trim() ? { imagePrompt: design.imagePrompt.trim() } : {}),
    scene: design.scene,
    scenesByLayout: {
      ...plan.scenesByLayout,
      [design.layout]: design.scene,
    },
    characterNames: design.characters.slice(0, 3),
    publishTitle: design.publish.title,
    publishDescription: design.publish.description,
  };
}
