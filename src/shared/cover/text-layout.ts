/**
 * 文字排版与元素尺寸：预览、导出、选中框共用，保证看到的就是导出的。
 *
 * - 尺寸以画面高 1080 为基准，乘 coverFrameScale 得到实际像素；4:3 导出整体缩到 0.75。
 * - 本集标题最多两行，超出最大宽度或两行时从设定字号每次缩小一成直到放下；
 *   其他文字只按换行符和最大宽度换行，不缩小。
 */
import { tokenizeCoverText } from './headline';
import type { CoverElement, CoverHeadline, CoverTextElement, CoverTextStyle } from './types';

export type CoverMeasure = (text: string, fontSize: number, style: CoverTextStyle) => number;

export interface CoverTextRun {
  text: string;
  color: string;
  /** 当前段与同行下一段之间是否插入空格（英文词间为 true，中文字间为 false）。 */
  spaceAfter?: boolean;
}

/** 文字块的排版结果（画面像素，未含旋转缩放）；宽高含底块内边距和露在字外的描边。 */
export interface CoverTextLayout {
  rows: CoverTextRun[][];
  fontSize: number;
  width: number;
  height: number;
  /** 底块垂直内边距（画面像素）。 */
  padding: number;
  /** 底块水平内边距（画面像素）；未单独设 paddingX 时与 padding 相等。 */
  paddingX: number;
  /**
   * 描边露在内边距外的宽度（画面像素）：描边一半画在字形外，没有底块盖住时要算进尺寸，
   * 否则选中框比看到的文字小。文字从 paddingX + inset / padding + inset 处开始画。
   */
  inset: number;
}

type Frame = { width: number; height: number };

const HEADLINE_MAX_ROWS = 2;
const SHRINK_STEP = 0.9;
const MIN_FONT_SIZE = 8;

/** 尺寸换算系数：16:9（1920×1080）为 1，1440×1080 为 0.75。 */
export function coverFrameScale(frame: Frame): number {
  return Math.min(frame.width / 1920, frame.height / 1080);
}

/** 将同行各段拼成用于宽度测量的完整字符串，只在带空白标记的段后加空格。 */
export function coverRowText(row: CoverTextRun[]): string {
  return row
    .map((run, index) => (index < row.length - 1 && run.spaceAfter ? `${run.text} ` : run.text))
    .join('');
}

/** 按词/字贪心折行；单个超宽词也占一行。 */
function wrapWords(
  words: CoverTextRun[],
  fontSize: number,
  maxWidth: number,
  style: CoverTextStyle,
  measure: CoverMeasure,
) {
  const rows: CoverTextRun[][] = [];
  let current: CoverTextRun[] = [];
  for (const word of words) {
    const candidate = [...current, word];
    if (current.length && measure(coverRowText(candidate), fontSize, style) > maxWidth) {
      rows.push(current);
      current = [word];
    } else {
      current = candidate;
    }
  }
  if (current.length) rows.push(current);
  return rows;
}

function textWidth(
  rows: CoverTextRun[][],
  fontSize: number,
  style: CoverTextStyle,
  measure: CoverMeasure,
) {
  return Math.max(0, ...rows.map((row) => measure(coverRowText(row), fontSize, style)));
}

/** 本集标题：按词/字上色，两行放不下就缩小。 */
function headlineRows(
  element: CoverTextElement,
  headline: CoverHeadline,
  initialSize: number,
  maxWidth: number,
  minSize: number,
  measure: CoverMeasure,
) {
  const words = tokenizeCoverText(headline.text).map((token, index) => ({
    text: token.text,
    spaceAfter: token.spaceAfter,
    color: headline.emphasis.includes(index)
      ? (element.emphasisFill ?? element.style.fill)
      : element.style.fill,
  }));
  let fontSize = initialSize;
  for (;;) {
    const rows = wrapWords(words, fontSize, maxWidth, element.style, measure);
    const fits =
      rows.length <= HEADLINE_MAX_ROWS &&
      textWidth(rows, fontSize, element.style, measure) <= maxWidth;
    if (fits || fontSize * SHRINK_STEP < minSize) return { rows, fontSize };
    fontSize *= SHRINK_STEP;
  }
}

/** 普通文字：按换行符分段，每段在最大宽度内按词/字折行。 */
function plainRows(
  element: CoverTextElement,
  fontSize: number,
  maxWidth: number,
  measure: CoverMeasure,
) {
  return element.text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) =>
      wrapWords(
        tokenizeCoverText(line).map((token) => ({
          text: token.text,
          spaceAfter: token.spaceAfter,
          color: element.style.fill,
        })),
        fontSize,
        maxWidth,
        element.style,
        measure,
      ),
    );
}

export function layoutCoverText(input: {
  element: CoverTextElement;
  headline?: CoverHeadline;
  frame: Frame;
  measure: CoverMeasure;
}): CoverTextLayout {
  const { element, frame, measure } = input;
  const scale = coverFrameScale(frame);
  const initialSize = element.style.fontSize * scale;
  const maxWidth = element.maxWidth ? element.maxWidth * frame.width : Infinity;
  const fitted =
    element.role === 'headline'
      ? headlineRows(
          element,
          input.headline ?? { text: '', emphasis: [] },
          initialSize,
          maxWidth,
          MIN_FONT_SIZE * scale,
          measure,
        )
      : { rows: plainRows(element, initialSize, maxWidth, measure), fontSize: initialSize };
  if (!fitted.rows.length)
    return {
      rows: [],
      fontSize: fitted.fontSize,
      width: 0,
      height: 0,
      padding: 0,
      paddingX: 0,
      inset: 0,
    };
  const padding = (element.background?.padding ?? 0) * scale;
  const paddingX = (element.background?.paddingX ?? element.background?.padding ?? 0) * scale;
  const borderWidth = (element.background?.borderWidth ?? 0) * scale;
  const inset = Math.max(
    0,
    fitted.fontSize * element.style.strokeWidth - Math.min(padding, paddingX),
  );
  return {
    rows: fitted.rows,
    fontSize: fitted.fontSize,
    width: Math.max(
      textWidth(fitted.rows, fitted.fontSize, element.style, measure) +
        (paddingX + inset + borderWidth) * 2,
      (element.background?.minWidth ?? 0) * scale,
    ),
    height: Math.max(
      fitted.rows.length * fitted.fontSize * element.style.lineHeight +
        (padding + inset + borderWidth) * 2,
      (element.background?.minHeight ?? 0) * scale,
    ),
    padding,
    paddingX,
    inset,
  };
}

/** 元素未变换时的尺寸（画面像素）。图片高按宽高比，图片未加载时按正方形。 */
export function coverElementSize(input: {
  element: CoverElement;
  headline?: CoverHeadline;
  frame: Frame;
  measure: CoverMeasure;
  imageAspect?: number;
}): { width: number; height: number } {
  const { element, frame } = input;
  if (element.kind === 'image') {
    const width = element.width * 1080 * coverFrameScale(frame);
    return { width, height: width / (input.imageAspect || 1) };
  }
  const layout = layoutCoverText({ ...input, element });
  return { width: layout.width, height: layout.height };
}
