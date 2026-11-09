/**
 * 本机装了哪些图文预设字体：界面只列出装了的字体，避免选了之后预览和导出都退回缺省字体。
 * 浏览器不提供“字体是否存在”的直接判断，这里用 canvas 量同一串文字：
 * 指定字体量出的宽度与通用字体（monospace、serif）都相同，说明退回了通用字体，即没装。
 */
import { GRAPHIC_FONTS, type GraphicFont } from './graphics';

// 中英文都有，大部分字体在这串文字上的宽度会与通用字体不同。
const SAMPLE = 'mmmmmmmmmmlliWwQq@#永和你好图文';
const SAMPLE_PX = 72;
const GENERIC_FAMILIES = ['monospace', 'serif'];

let installed: (typeof GRAPHIC_FONTS)[number][] | undefined;

function isInstalled(context: CanvasRenderingContext2D, family: GraphicFont) {
  return GENERIC_FAMILIES.some((generic) => {
    context.font = `700 ${SAMPLE_PX}px ${generic}`;
    const genericWidth = context.measureText(SAMPLE).width;
    context.font = `700 ${SAMPLE_PX}px "${family}", ${generic}`;
    return context.measureText(SAMPLE).width !== genericWidth;
  });
}

/** 本机装了的预设字体，按 GRAPHIC_FONTS 的顺序；第一次调用时检测并缓存。 */
export function installedGraphicFonts() {
  if (installed) return installed;
  const context = document.createElement('canvas').getContext('2d');
  // 量不了字时全部列出，由系统自行退回。
  installed = context
    ? GRAPHIC_FONTS.filter((font) => isInstalled(context, font.family))
    : [...GRAPHIC_FONTS];
  return installed;
}
