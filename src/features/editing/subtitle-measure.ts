/**
 * 量字幕：按最大宽度折行，记下各行文字和最宽一行的宽度（成片像素）。
 * 监视器预览和导出都按这份结果排版——导出按这些行逐行写进 ASS、不再让 libass 自己折行，
 * 背景框（含圆角）也按最宽一行画，两边折行位置和框的大小一致。
 * 量字用与导出相同的字体（Arial 粗体），字号按 libass 的口径换算（见 ASS_ARIAL_EM）。
 * 界面默认用画布量字；后台进程没有画布，传入 measureArialBoldWidth 按字宽表估算。
 */
import { wrapText } from './graphics-measure';
import { subtitleStyle, type EditSubtitle, type TranslationTrack } from './subtitles';
import {
  ASS_ARIAL_EM,
  resolveSubtitleStyle,
  type ResolvedSubtitleStyle,
  type SubtitleLayout,
  type SubtitleStyle,
} from './subtitle-style';

/** 量一行文字的像素宽度：text 为一行文字，cssFontSize 为 CSS 像素字号。 */
export type SubtitleWidthMeasurer = (text: string, cssFontSize: number) => number;

// ASS 一条字幕最多写这么多行，再多也看不完。
const MAX_ROWS = 20;
let context: CanvasRenderingContext2D | null | undefined;

/** 界面里的默认量法：用画布按 Arial 粗体量；首次调用时才创建画布，导入本模块不访问 DOM。 */
export function measureCanvasWidth(text: string, cssFontSize: number) {
  if (context === undefined) context = document.createElement('canvas').getContext('2d');
  if (!context) return text.length * cssFontSize * 0.56;
  context.font = `700 ${cssFontSize}px Arial, sans-serif`;
  return context.measureText(text).width;
}

/** 一条字幕的排版：按样式里的最大宽度折行，宽度取最宽一行（不超过画面宽度）。 */
export function measureSubtitleLayout(
  text: string,
  style: ResolvedSubtitleStyle,
  frame: { width: number; height: number },
  measureWidth: SubtitleWidthMeasurer = measureCanvasWidth,
): SubtitleLayout {
  const cssFontSize = subtitleStyle(frame).fontSize * ASS_ARIAL_EM;
  const rows = wrapText(text, frame.width * style.maxWidth, (row) =>
    measureWidth(row, cssFontSize),
  ).slice(0, MAX_ROWS);
  const width = Math.max(0, ...rows.map((row) => measureWidth(row, cssFontSize)));
  return { rows, width: Math.ceil(Math.min(width, frame.width)) };
}

/** 导出前调用：量出全部字幕的排版，按字幕 id 交给导出。 */
export function measureSubtitleLayouts(
  subtitles: EditSubtitle[],
  videoStyle: SubtitleStyle | undefined,
  frame: { width: number; height: number },
  translationTrack?: TranslationTrack,
  measureWidth: SubtitleWidthMeasurer = measureCanvasWidth,
) {
  const layouts: Record<string, SubtitleLayout> = {};
  for (const subtitle of subtitles)
    if (subtitle.text.trim())
      layouts[subtitle.id] = measureSubtitleLayout(
        subtitle.text,
        resolveSubtitleStyle(
          subtitle.track === 'translation' ? translationTrack?.style : videoStyle,
          subtitle.style,
        ),
        frame,
        measureWidth,
      );
  return layouts;
}
