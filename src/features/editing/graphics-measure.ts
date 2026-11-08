/**
 * 在界面里量图文文字：按模板的最大宽度折行，记下每行文字和最宽一行相对字号的宽度。
 * 导出在后台进程里没有浏览器，靠这里存下的结果画出包住文字的色块（见 graphics.ts）。
 * 量字用与导出相同的粗体 Arial，中文由系统字体补齐。
 */
import { GRAPHIC_FONT, maxLineEm, type GraphicContent, type GraphicLine } from './graphics';

// 用 100px 字号量，结果除以 100 得到相对字号的倍数。
const MEASURE_PX = 100;
let context: CanvasRenderingContext2D | null | undefined;

function measureEm(text: string) {
  if (context === undefined) context = document.createElement('canvas').getContext('2d');
  if (!context) return text.length * 0.56;
  context.font = `700 ${MEASURE_PX}px ${GRAPHIC_FONT}, "Microsoft YaHei", sans-serif`;
  return context.measureText(text).width / MEASURE_PX;
}

/** 把一段文字按最大宽度折行：英文按词断开，中文等没有空格的长串按字断开。 */
function wrap(text: string, maxEm: number) {
  const rows: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let row = '';
    const tokens = paragraph.match(/[⺀-￿]|[^\s⺀-￿]+|\s+/g) ?? [''];
    for (const token of tokens) {
      const next = row + token;
      if (!row.trim() || measureEm(next.trimEnd()) <= maxEm) {
        row = next;
        continue;
      }
      rows.push(row.trimEnd());
      row = token.trimStart();
    }
    rows.push(row.trimEnd());
  }
  return rows;
}

function measureLine(line: GraphicLine, maxEm: number): GraphicLine {
  const rows = wrap(line.text, maxEm);
  const widthEm = Math.max(0.5, ...rows.map(measureEm));
  return { ...line, rows, widthEm: Math.round(widthEm * 1000) / 1000 };
}

/** 新建或修改图文（含素材）后调用：按当前画面尺寸重新折行、量宽；图片没有文字，原样返回。 */
export function measureGraphic<T extends GraphicContent>(
  graphic: T,
  frame: { width: number; height: number },
): T {
  if (graphic.template === 'image') return graphic;
  const maxEm = maxLineEm(graphic.template, frame);
  return { ...graphic, lines: graphic.lines.map((line) => measureLine(line, maxEm)) };
}
