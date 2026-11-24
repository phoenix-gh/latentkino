/**
 * 版式示意图：16:9 小画面里画出人物位置（留白之外）和文字块位置，
 * 位置与 legacy-layout 的版式规则大致对应，只用于直观挑选，不按真实文字测量。
 */
import { uiText } from '../../renderer/i18n/text';
import type { CoverLayoutId } from '../../shared/cover';

const WIDTH = 160;
const HEIGHT = 90;
const BRAND = '#ffffff';
const SUBTITLE = '#22d3ee';
const HEADLINE = '#facc15';

type Bar = { x: number; y: number; width: number; height: number; fill: string };
type Figure = { x: number; y: number; size: number };

/** 每个版式的人物和文字块（示意图坐标）。 */
const SKETCHES: Record<CoverLayoutId, { figures: Figure[]; bars: Bar[] }> = {
  // 人物在中上部，下方三分之一留给文字
  bottom: {
    figures: [
      { x: 52, y: 18, size: 15 },
      { x: 80, y: 13, size: 17 },
      { x: 108, y: 18, size: 15 },
    ],
    bars: [
      { x: 36, y: 52, width: 66, height: 10, fill: BRAND },
      { x: 105, y: 56, width: 22, height: 5, fill: SUBTITLE },
      { x: 22, y: 67, width: 104, height: 8, fill: HEADLINE },
      { x: 36, y: 77, width: 76, height: 8, fill: HEADLINE },
    ],
  },
  // 人物在右半边，左侧留给文字
  left: {
    figures: [
      { x: 100, y: 30, size: 16 },
      { x: 122, y: 24, size: 18 },
      { x: 144, y: 32, size: 15 },
    ],
    bars: [
      { x: 7, y: 22, width: 30, height: 5, fill: SUBTITLE },
      { x: 7, y: 30, width: 56, height: 11, fill: BRAND },
      { x: 7, y: 43, width: 44, height: 11, fill: BRAND },
      { x: 7, y: 60, width: 64, height: 8, fill: HEADLINE },
      { x: 7, y: 71, width: 50, height: 8, fill: HEADLINE },
    ],
  },
  // 人物在左半边，右侧留给文字；文字底边抬高，避开右下角时长标签
  right: {
    figures: [
      { x: 18, y: 30, size: 15 },
      { x: 40, y: 24, size: 18 },
      { x: 62, y: 32, size: 16 },
    ],
    bars: [
      { x: 86, y: 22, width: 30, height: 5, fill: SUBTITLE },
      { x: 86, y: 30, width: 56, height: 11, fill: BRAND },
      { x: 86, y: 43, width: 44, height: 11, fill: BRAND },
      { x: 86, y: 58, width: 64, height: 8, fill: HEADLINE },
      { x: 86, y: 69, width: 50, height: 8, fill: HEADLINE },
    ],
  },
  // 文字在上方，人物在下半部分
  top: {
    figures: [
      { x: 52, y: 56, size: 15 },
      { x: 80, y: 52, size: 17 },
      { x: 108, y: 56, size: 15 },
    ],
    bars: [
      { x: 36, y: 6, width: 66, height: 10, fill: BRAND },
      { x: 105, y: 10, width: 22, height: 5, fill: SUBTITLE },
      { x: 22, y: 21, width: 104, height: 8, fill: HEADLINE },
      { x: 36, y: 31, width: 76, height: 8, fill: HEADLINE },
    ],
  },
};

/** 一个简化的人物：圆头加圆角身体。 */
function FigureShape({ x, y, size }: Figure) {
  return (
    <g fill="#94a3b8">
      <circle cx={x} cy={y} r={size * 0.32} />
      <rect
        x={x - size * 0.5}
        y={y + size * 0.38}
        width={size}
        height={size * 1.1}
        rx={size * 0.3}
      />
    </g>
  );
}

export function LayoutPreview({ layout, label }: { layout: CoverLayoutId; label: string }) {
  const sketch = SKETCHES[layout];
  return (
    <svg
      className="cover-layout-preview"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={uiText('{0}示意图', uiText(label))}
    >
      <rect width={WIDTH} height={HEIGHT} rx={4} fill="#334155" />
      {sketch.figures.map((figure, index) => (
        <FigureShape key={index} {...figure} />
      ))}
      {sketch.bars.map((bar, index) => (
        <rect key={index} {...bar} rx={bar.height / 2} />
      ))}
      {/* 等级角标在右上角 */}
      <rect x={136} y={5} width={19} height={13} rx={2} fill="#a855f7" />
    </svg>
  );
}
