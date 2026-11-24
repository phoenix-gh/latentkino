/**
 * 字幕外观：最大宽度、文字颜色、背景（颜色、不透明度、圆角）。剪辑工程上有一份本视频的默认样式，每条字幕可以单独覆盖
 * 其中的某几项；没覆盖的项沿用默认，默认也没设的项用内置值（白字、无背景、宽度 88%）。
 * 实时预览和导出（ASS）都按 resolveSubtitleStyle 的结果画，保证两边一致。
 */

/** 一份字幕样式；每一项都可以不写，表示沿用上一级（单条 → 本视频默认 → 内置）。 */
export interface SubtitleStyle {
  /** 成片画布中的水平中心和文字下沿，按宽高比例保存。未指定的轴沿用自动排版。 */
  positionX?: number;
  positionY?: number;
  /** 字幕区域最大宽度，占画面宽度的比例（0.3–1），居中；文字超过时换行。 */
  maxWidth?: number;
  /** 文字颜色 #RRGGBB。 */
  color?: string;
  /** 背景颜色 #RRGGBB；'none' 表示不要背景（单条字幕可以用它去掉默认背景）。 */
  background?: string;
  /** 背景不透明度（0.1–1）。 */
  backgroundOpacity?: number;
  /** 背景圆角（0–1）：0 为直角，1 时单行字幕的背景两端是半圆。 */
  backgroundRadius?: number;
}

/** 解析后的完整样式，每项都有值。 */
export interface ResolvedSubtitleStyle {
  positionX?: number;
  positionY?: number;
  maxWidth: number;
  color: string;
  background: string | 'none';
  backgroundOpacity: number;
  backgroundRadius: number;
}

export const MIN_SUBTITLE_WIDTH = 0.3;
export const MIN_SUBTITLE_BACKGROUND_OPACITY = 0.1;
export type SubtitleStyleScope = 'track' | 'subtitle';
export type SubtitlePosition = Pick<SubtitleStyle, 'positionX' | 'positionY'>;

// 内置样式：白字黑描边、无背景，左右各留 6%（与改版前的字幕一致）。
export const BUILTIN_SUBTITLE_STYLE: ResolvedSubtitleStyle = {
  maxWidth: 0.88,
  color: '#FFFFFF',
  background: 'none',
  backgroundOpacity: 0.6,
  backgroundRadius: 0,
};

/**
 * libass 的字号按字体的上伸部 + 下伸部算（Arial 为 2288 / 2048 个 em），同样的数值比浏览器里的
 * font-size 小约 10%：ASS 字号 100 的 Arial 相当于 CSS 的 89.5px，一行高正好 100。
 * 预览和量字都乘这个系数，与导出的字一样大。
 */
export const ASS_ARIAL_EM = 2048 / 2288;

/** 常用的文字颜色和背景色，界面上做成色块。 */
export const SUBTITLE_TEXT_COLORS = [
  { value: '#FFFFFF', label: '白色文字' },
  { value: '#FFE14D', label: '黄色文字' },
];
export const SUBTITLE_BACKGROUNDS = [
  { value: '#000000', label: '黑色背景' },
  { value: '#FFFFFF', label: '白色背景' },
];

const HEX = /^#[0-9A-F]{6}$/;

/**
 * 整理一份样式：去掉无效或越界的项，颜色转大写；全部为空时返回 undefined，
 * 保存时不写这个字段。
 */
export function normalizeSubtitleStyle(style: SubtitleStyle | undefined) {
  if (!style) return undefined;
  const result: SubtitleStyle = {};
  for (const axis of ['positionX', 'positionY'] as const) {
    const value = style[axis];
    if (value !== undefined && Number.isFinite(value))
      result[axis] = Math.min(1, Math.max(0, Number(value.toFixed(3))));
  }
  if (Number.isFinite(style.maxWidth))
    result.maxWidth = Math.min(1, Math.max(MIN_SUBTITLE_WIDTH, Number(style.maxWidth!.toFixed(3))));
  const color = style.color?.toUpperCase();
  if (color && HEX.test(color)) result.color = color;
  const background = style.background === 'none' ? 'none' : style.background?.toUpperCase();
  if (background === 'none' || (background && HEX.test(background))) result.background = background;
  if (Number.isFinite(style.backgroundOpacity))
    result.backgroundOpacity = Math.min(
      1,
      Math.max(MIN_SUBTITLE_BACKGROUND_OPACITY, Number(style.backgroundOpacity!.toFixed(2))),
    );
  if (Number.isFinite(style.backgroundRadius))
    result.backgroundRadius = Math.min(1, Math.max(0, Number(style.backgroundRadius!.toFixed(2))));
  return Object.keys(result).length ? result : undefined;
}

/** 某条字幕最终的样式：单条覆盖优先，其次本视频默认，最后内置值。 */
export function resolveSubtitleStyle(
  videoDefault: SubtitleStyle | undefined,
  own: SubtitleStyle | undefined,
): ResolvedSubtitleStyle {
  return {
    ...BUILTIN_SUBTITLE_STYLE,
    ...normalizeSubtitleStyle(videoDefault),
    ...normalizeSubtitleStyle(own),
  };
}

/** 背景的 CSS 颜色（带不透明度）；没有背景时为 undefined。 */
export function subtitleBackgroundCss(style: ResolvedSubtitleStyle) {
  if (style.background === 'none') return undefined;
  const alpha = Math.round(style.backgroundOpacity * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return style.background + alpha;
}

// ASS 颜色写成 &HAABBGGRR，AA 是透明度（00 不透明）。
function assColor(hex: string, opacity = 1) {
  const red = hex.slice(1, 3);
  const green = hex.slice(3, 5);
  const blue = hex.slice(5, 7);
  const alpha = (255 - Math.round(opacity * 255)).toString(16).padStart(2, '0').toUpperCase();
  return `&H${alpha}${blue}${green}${red}`;
}

/**
 * 一种样式在 ASS 里的 Style 行。有背景时用 libass 的 BorderStyle=4：整段字幕后面一个背景框
 * （颜色取 BackColour，Shadow 作为框的内边距），文字描边照常保留；没有背景时用普通描边样式。
 * 最大宽度换算成左右边距。
 */
export function subtitleAssStyleLine(
  name: string,
  style: ResolvedSubtitleStyle,
  metrics: { fontSize: number; outline: number; marginV: number; padding: number },
  frame: { width: number },
) {
  const marginH = Math.round((frame.width * (1 - style.maxWidth)) / 2);
  const boxed = style.background !== 'none';
  const back = boxed ? assColor(style.background, style.backgroundOpacity) : '&H80000000';
  return [
    `Style: ${name}`,
    'Arial',
    metrics.fontSize,
    assColor(style.color),
    '&H00FFFFFF',
    '&H00000000',
    back,
    '-1,0,0,0,100,100,0,0',
    boxed ? 4 : 1,
    metrics.outline,
    boxed ? metrics.padding : 0,
    2,
    marginH,
    marginH,
    metrics.marginV,
    1,
  ].join(',');
}

/** 背景框的圆角半径（像素）：按单行背景框高度（一行字 + 上下内边距）的一半乘圆角比例。 */
export function subtitleBoxRadius(
  style: ResolvedSubtitleStyle,
  metrics: { fontSize: number; padding: number },
) {
  return (style.backgroundRadius * (metrics.fontSize + metrics.padding * 2)) / 2;
}

/**
 * 字幕在界面里量好的排版：折好的各行文字和最宽一行的宽度（成片像素）。
 * 导出在后台进程里没法量字，按它逐行写文字、画包住文字的背景框（见 buildAss）。
 */
export interface SubtitleLayout {
  rows: string[];
  width: number;
}

/** 背景框（绘图）的 ASS 颜色覆盖：填充色和透明度。 */
export function subtitleBoxAssColor(style: ResolvedSubtitleStyle) {
  const color = assColor(style.background, style.backgroundOpacity);
  return { fill: `&H${color.slice(4)}&`, alpha: `&H${color.slice(2, 4)}&` };
}
