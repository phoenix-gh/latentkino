/**
 * 后台进程量字幕宽度：没有浏览器画布时，按 Arial 粗体的字宽表估算一行文字的像素宽度。
 * 外部 agent 导出成片时由后台自己排版，用这里的结果折行、画圆角背景，和界面导出效果一致。
 * Helvetica-Bold 的 AFM 字宽与 Arial Bold 度量兼容，单位是千分之一个字号（em）。
 */

// 可打印 ASCII（空格到 ~）的字宽，下标为字符码减 32。
const ASCII_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
// 中日韩文字、全角符号和表情按一个字号宽（1000）估算。
const WIDE_WIDTH = 1000;
// 其他字符（如带重音的拉丁字母、西里尔字母）没有逐字表，按常见平均宽度近似。
const OTHER_WIDTH = 600;

/** 中日韩、全角和表情字符：系统字体补齐时基本都是方块宽度。 */
function isWideCharacter(codePoint: number) {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

/** 单个字符的字宽（千分之一 em）。 */
function characterWidth(character: string) {
  const codePoint = character.codePointAt(0) ?? 0;
  if (codePoint >= 32 && codePoint <= 126) return ASCII_BOLD_WIDTHS[codePoint - 32];
  if (isWideCharacter(codePoint)) return WIDE_WIDTH;
  // 组合符号、零宽字符和变体选择符不占宽度。
  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x200b && codePoint <= 0x200f) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
  )
    return 0;
  return OTHER_WIDTH;
}

/** 按 Arial 粗体估算一行文字在给定 CSS 字号下的像素宽度。 */
export function measureArialBoldWidth(text: string, cssFontSize: number) {
  let units = 0;
  for (const character of text) units += characterWidth(character);
  return (units / 1000) * cssFontSize;
}
