/**
 * 旧版封面版式（重构前的自动排版）：只给迁移和“套用版式”计算内置元素的位置用。
 * 计算逻辑与重构前完全一致，迁移后的元素才能和旧封面逐块对齐。
 */
import type { CoverHeadline, CoverLayoutId } from './types';
import { COVER_SIZE } from './frame';
import { headlineWords, normalizeHeadline } from './headline';

export interface LegacyTextStyle {
  /** 字体族名：图文字体清单里的系统字体，或导入字体的族名。 */
  font: string;
  /** 导入字体时的媒体文件 id；渲染前要先加载。 */
  fontFileId?: string;
  fill: string;
  stroke: string;
  /** 描边宽度相对字号的倍数。 */
  strokeRatio: number;
  shadow: boolean;
}
/** 画布上可单独选中、变换的元素；角标的底块和文字是一个元素。 */
export type LegacyElementId = 'brand' | 'subtitle' | 'headline' | 'badge';
/**
 * 元素在自动版式之上的手动变换，绕元素中心进行。
 * x、y 是相对画面宽高的平移，导出其他比例时按比例换算；rotation 为角度，顺时针为正。
 */
export interface LegacyTransform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export type LegacyTransforms = Partial<Record<LegacyElementId, LegacyTransform>>;

export const LEGACY_IDENTITY: LegacyTransform = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

/** 旧版模板里与排版有关的字段。 */
export interface LegacyCoverTemplate {
  elementTransforms?: LegacyTransforms;
  brandText: string;
  subtitleText: string;
  badgeText: string;
  brandStyle: LegacyTextStyle;
  subtitleStyle: LegacyTextStyle;
  headlineStyle: LegacyTextStyle;
  headlineAccent: string;
  badgeFill: string;
  badgeTextColor: string;
}

/** 旧版封面里与排版有关的字段。 */
export interface LegacyVideoCover {
  headline: CoverHeadline;
  layout: CoverLayoutId;
  headlineNudge?: { x: number; y: number; scale: number };
  elementTransforms?: LegacyTransforms;
}

export const MAX_HEADLINE_ROWS = 2;
const LINE_HEIGHT = 1.1;
/** 右下角时长标签保留区（相对画面宽高）。 */
const RESERVED = { left: 0.82, top: 0.86 };

function textStyle(fill: string, stroke: string, strokeRatio = 0.12): LegacyTextStyle {
  return { font: 'Arial Black', fill, stroke, strokeRatio, shadow: true };
}

/** 旧版默认模板的排版字段：白色品牌标题、青色副标题、黄色本集标题、紫色等级角标。 */
export function defaultLegacyTemplate(projectName: string): LegacyCoverTemplate {
  return {
    brandText: projectName.trim().toUpperCase(),
    subtitleText: 'for beginners',
    badgeText: 'A2\nLEVEL',
    brandStyle: textStyle('#FFFFFF', '#111111'),
    subtitleStyle: textStyle('#5CE1E6', '#0B2A4A', 0.08),
    headlineStyle: textStyle('#FFE135', '#111111'),
    headlineAccent: '#5CE1E6',
    badgeFill: '#A855F7',
    badgeTextColor: '#FFFFFF',
  };
}

export interface CoverTextRun {
  text: string;
  color: string;
}

export interface CoverDrawText {
  role: 'brand' | 'subtitle' | 'headline' | 'badge';
  /** 每行若干段；同一行的段之间用一个空格连接。 */
  rows: CoverTextRun[][];
  /** align 为 left 时是左边缘，center 时是中线。 */
  x: number;
  /** 第一行的顶边；行高为字号的 1.1 倍。 */
  y: number;
  fontSize: number;
  align: 'left' | 'center';
  style: LegacyTextStyle;
}

export interface CoverDrawBadge {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  fill: string;
}

type Measure = (text: string, fontSize: number, style: LegacyTextStyle) => number;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function rowText(row: CoverTextRun[]) {
  return row.map((run) => run.text).join(' ');
}

/** 按词贪心折行；单个词超宽时也占一行，由调用方缩小字号。 */
function wrapWords(
  words: CoverTextRun[],
  fontSize: number,
  maxWidth: number,
  style: LegacyTextStyle,
  measure: Measure,
) {
  const rows: CoverTextRun[][] = [];
  let current: CoverTextRun[] = [];
  for (const word of words) {
    const candidate = [...current, word];
    if (current.length && measure(rowText(candidate), fontSize, style) > maxWidth) {
      rows.push(current);
      current = [word];
    } else {
      current = candidate;
    }
  }
  if (current.length) rows.push(current);
  return rows;
}

/** 从初始字号开始每次缩小一成，直到行数不超过 maxRows 且每行都放得下。 */
function fitText(input: {
  words: CoverTextRun[];
  initialSize: number;
  maxWidth: number;
  maxRows: number;
  style: LegacyTextStyle;
  measure: Measure;
}) {
  let fontSize = input.initialSize;
  for (;;) {
    const rows = wrapWords(input.words, fontSize, input.maxWidth, input.style, input.measure);
    const fits =
      rows.length <= input.maxRows &&
      rows.every((row) => input.measure(rowText(row), fontSize, input.style) <= input.maxWidth);
    if (fits || fontSize < 8) return { rows, fontSize };
    fontSize *= 0.9;
  }
}

function blockWidth(text: Pick<CoverDrawText, 'rows' | 'fontSize' | 'style'>, measure: Measure) {
  return Math.max(0, ...text.rows.map((row) => measure(rowText(row), text.fontSize, text.style)));
}

function blockBox(text: CoverDrawText, measure: Measure): Box {
  const width = blockWidth(text, measure);
  const left = text.align === 'center' ? text.x - width / 2 : text.x;
  return {
    left,
    right: left + width,
    top: text.y,
    bottom: text.y + text.rows.length * text.fontSize * LINE_HEIGHT,
  };
}

function overlaps(first: Box, second: Box) {
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
}

function plainRows(text: string, color: string) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => [{ text: line, color }]);
}

/** 把标题移回画布内，并避开右下角保留区和角标。 */
function clampHeadline(
  text: CoverDrawText,
  frame: { width: number; height: number },
  obstacles: Box[],
  measure: Measure,
) {
  const shift = (dx: number, dy: number) => {
    text.x += dx;
    text.y += dy;
  };
  let box = blockBox(text, measure);
  if (box.left < 0) shift(-box.left, 0);
  box = blockBox(text, measure);
  if (box.right > frame.width) shift(frame.width - box.right, 0);
  box = blockBox(text, measure);
  if (box.top < 0) shift(0, -box.top);
  box = blockBox(text, measure);
  if (box.bottom > frame.height) shift(0, frame.height - box.bottom);
  for (const obstacle of obstacles) {
    box = blockBox(text, measure);
    if (!overlaps(box, obstacle)) continue;
    // 保留区在右下角：向左让开；角标在右上角：向下让开。
    if (obstacle.bottom >= frame.height) shift(obstacle.left - box.right, 0);
    else shift(0, obstacle.bottom - box.top);
  }
}

function finiteOr(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampScale(value: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

/** 元素实际使用的变换：本集调整优先，其次系列默认；存储里的异常值回落到不变换。 */
export function legacyElementTransform(
  template: LegacyCoverTemplate,
  cover: LegacyVideoCover,
  id: LegacyElementId,
): LegacyTransform {
  const stored = cover.elementTransforms?.[id] ?? template.elementTransforms?.[id];
  if (!stored) return LEGACY_IDENTITY;
  return {
    x: finiteOr(stored.x, 0),
    y: finiteOr(stored.y, 0),
    rotation: finiteOr(stored.rotation, 0),
    scaleX: clampScale(finiteOr(stored.scaleX, 1)),
    scaleY: clampScale(finiteOr(stored.scaleY, 1)),
  };
}

export interface LegacyElement {
  /** 自动版式给出的位置（未变换）。 */
  box: Box;
  transform: LegacyTransform;
}

type Point = { x: number; y: number };
type Frame = { width: number; height: number };
export function legacyCoverLayout(input: {
  template: LegacyCoverTemplate;
  cover: LegacyVideoCover;
  frame: { width: number; height: number };
  measure: Measure;
}): {
  texts: CoverDrawText[];
  badge?: CoverDrawBadge;
  /** 各元素未变换的位置和要叠加的变换；空文字的元素没有条目。 */
  elements: Partial<Record<LegacyElementId, LegacyElement>>;
  background: { scale: number; offsetX: number; offsetY: number };
} {
  const { template, cover, frame, measure } = input;
  const width = frame.width;
  const height = frame.height;
  const texts: CoverDrawText[] = [];

  const scale = Math.max(width / COVER_SIZE.width, height / COVER_SIZE.height);
  const background = {
    scale,
    offsetX: (width - COVER_SIZE.width * scale) / 2,
    offsetY: (height - COVER_SIZE.height * scale) / 2,
  };

  // 角标：右上角圆角块，文字逐行居中。
  let badge: CoverDrawBadge | undefined;
  const badgeRows = plainRows(template.badgeText, template.badgeTextColor);
  if (badgeRows.length) {
    const badgeHeight = height * 0.17;
    const badgeWidth = Math.max(width * 0.12, badgeHeight * 1.1);
    badge = {
      x: width - badgeWidth - width * 0.02,
      y: height * 0.03,
      width: badgeWidth,
      height: badgeHeight,
      radius: badgeHeight * 0.16,
      fill: template.badgeFill,
    };
    const badgeFont = fitText({
      words: badgeRows.flat(),
      initialSize: (badgeHeight * 0.8) / (badgeRows.length * LINE_HEIGHT),
      maxWidth: badgeWidth * 0.86,
      maxRows: badgeRows.length,
      style: { ...template.brandStyle, strokeRatio: 0, shadow: false },
      measure,
    }).fontSize;
    texts.push({
      role: 'badge',
      rows: badgeRows,
      x: badge.x + badgeWidth / 2,
      y: badge.y + (badgeHeight - badgeRows.length * badgeFont * LINE_HEIGHT) / 2,
      fontSize: badgeFont,
      align: 'center',
      style: {
        ...template.brandStyle,
        fill: template.badgeTextColor,
        strokeRatio: 0,
        shadow: false,
      },
    });
  }

  // 竖排（左侧、右侧）：文字区约半屏宽、左对齐、品牌标题可两行；
  // 横排（底部、顶部）：文字区 76% 宽、居中。右侧竖排的文字区在右半边，底边抬高到时长标签区之上；
  // 顶部横排先按底部排好，最后整组移到画面上方。
  const left = cover.layout === 'left' || cover.layout === 'right';
  const marginX = width * 0.04;
  const regionWidth = left ? width * 0.46 : width * 0.76;
  const align: CoverDrawText['align'] = left ? 'left' : 'center';
  const anchorX =
    cover.layout === 'right'
      ? width - marginX - regionWidth
      : left
        ? marginX
        : marginX + regionWidth / 2;
  const bottomLine =
    cover.layout === 'right' ? height * RESERVED.top - height * 0.02 : height * 0.95;

  // 本集标题：最多两行，放不下时缩字号；强调词换色。
  const headline = normalizeHeadline(cover.headline);
  const headlineWordsWithColor = headlineWords(headline.text).map((word, index) => ({
    text: word,
    color: headline.emphasis.includes(index)
      ? template.headlineAccent
      : template.headlineStyle.fill,
  }));
  const nudge = cover.headlineNudge ?? { x: 0, y: 0, scale: 1 };
  const headlineFit = fitText({
    words: headlineWordsWithColor,
    initialSize: height * 0.13 * Math.min(1.4, Math.max(0.6, nudge.scale)),
    maxWidth: regionWidth,
    maxRows: MAX_HEADLINE_ROWS,
    style: template.headlineStyle,
    measure,
  });
  const headlineText: CoverDrawText = {
    role: 'headline',
    rows: headlineFit.rows,
    x: anchorX,
    y: bottomLine - headlineFit.rows.length * headlineFit.fontSize * LINE_HEIGHT,
    fontSize: headlineFit.fontSize,
    align,
    style: template.headlineStyle,
  };

  // 品牌标题在本集标题上方；左侧布局允许两行。
  const brandFit = fitText({
    words: template.brandText
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => ({
        text: word,
        color: template.brandStyle.fill,
      })),
    initialSize: height * (left ? 0.17 : 0.15),
    maxWidth: regionWidth,
    maxRows: left ? 2 : 1,
    style: template.brandStyle,
    measure,
  });
  const brandHeight = brandFit.rows.length * brandFit.fontSize * LINE_HEIGHT;
  const brandTop = headlineText.y - brandHeight - height * 0.01;
  const brandText: CoverDrawText = {
    role: 'brand',
    rows: brandFit.rows,
    x: anchorX,
    y: brandTop,
    fontSize: brandFit.fontSize,
    align,
    style: template.brandStyle,
  };

  // 副标题：底部布局放在品牌标题右侧（放得下时整组居中），否则放在品牌标题上方。
  let subtitleText: CoverDrawText | undefined;
  if (template.subtitleText.trim()) {
    const subtitleFit = fitText({
      words: [{ text: template.subtitleText.trim(), color: template.subtitleStyle.fill }],
      initialSize: height * 0.055,
      maxWidth: regionWidth,
      maxRows: 1,
      style: template.subtitleStyle,
      measure,
    });
    const subtitleWidth = blockWidth({ ...subtitleFit, style: template.subtitleStyle }, measure);
    const brandWidth = blockWidth(brandText, measure);
    const gap = width * 0.012;
    const besideBrand =
      !left && brandFit.rows.length === 1 && brandWidth + gap + subtitleWidth <= regionWidth;
    if (besideBrand) {
      const groupLeft = anchorX - (brandWidth + gap + subtitleWidth) / 2;
      brandText.align = 'left';
      brandText.x = groupLeft;
      subtitleText = {
        role: 'subtitle',
        rows: subtitleFit.rows,
        x: groupLeft + brandWidth + gap,
        y: brandTop + brandHeight - subtitleFit.fontSize * LINE_HEIGHT * 1.15,
        fontSize: subtitleFit.fontSize,
        align: 'left',
        style: template.subtitleStyle,
      };
    } else {
      subtitleText = {
        role: 'subtitle',
        rows: subtitleFit.rows,
        x: anchorX,
        y: brandTop - subtitleFit.fontSize * LINE_HEIGHT,
        fontSize: subtitleFit.fontSize,
        align,
        style: template.subtitleStyle,
      };
    }
  }

  if (cover.layout === 'top') {
    const stack = [brandText, headlineText, ...(subtitleText ? [subtitleText] : [])];
    const shift = height * 0.05 - Math.min(...stack.map((text) => text.y));
    for (const text of stack) text.y += shift;
  }

  headlineText.x += nudge.x * width;
  headlineText.y += nudge.y * height;
  const reserved: Box = {
    left: width * RESERVED.left,
    right: width,
    top: height * RESERVED.top,
    bottom: height,
  };
  const obstacles: Box[] = [reserved];
  if (badge)
    obstacles.push({
      left: badge.x,
      right: badge.x + badge.width,
      top: badge.y,
      bottom: badge.y + badge.height,
    });
  clampHeadline(headlineText, frame, obstacles, measure);

  texts.unshift(...(subtitleText ? [subtitleText] : []), brandText, headlineText);
  const elements: Partial<Record<LegacyElementId, LegacyElement>> = {};
  for (const text of texts) {
    if (text.role === 'badge' || !text.rows.length) continue;
    elements[text.role] = {
      box: blockBox(text, measure),
      transform: legacyElementTransform(template, cover, text.role),
    };
  }
  if (badge)
    elements.badge = {
      box: {
        left: badge.x,
        right: badge.x + badge.width,
        top: badge.y,
        bottom: badge.y + badge.height,
      },
      transform: legacyElementTransform(template, cover, 'badge'),
    };
  return { texts, badge, elements, background };
}
