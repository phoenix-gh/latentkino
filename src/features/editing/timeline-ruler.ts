// 时间轴刻度尺：缩放变小时加大标签间隔，避免刻度文字挤在一起重叠。
// 时间轴组件的 scale 是「每个标签之间的秒数」，界面按这里选出的间隔设置 scale 和 scaleWidth。

// 「00:00」这样的标签约 36px 宽，留出间距后相邻标签至少隔开这么多像素。
const MIN_LABEL_SPACING_PX = 64;
// 候选间隔（秒），都是常见剪辑软件刻度尺用的整齐数值。
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300];

/** 每秒 pixelsPerSecond 像素时，刻度标签每隔多少秒标一次。 */
export function rulerStepSeconds(pixelsPerSecond: number) {
  const step = RULER_STEPS.find((seconds) => seconds * pixelsPerSecond >= MIN_LABEL_SPACING_PX);
  return step ?? RULER_STEPS[RULER_STEPS.length - 1];
}

/** 刻度标签都落在整秒上，按「分:秒」显示。 */
export function rulerLabel(seconds: number) {
  const totalSeconds = Math.max(0, Math.round(seconds));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const rest = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${rest}`;
}
