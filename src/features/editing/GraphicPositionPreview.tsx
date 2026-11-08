import { ProgramGraphics } from './ProgramGraphics';
import {
  GRAPHIC_POSITIONS,
  defaultPosition,
  type EditGraphic,
  type GraphicContent,
  type GraphicPosition,
} from './graphics';

// 落点在 3×3 网格里的位置（行、列，1 起）；上中、下中留给字幕和标题，不提供。
const SPOTS: Record<GraphicPosition, { row: number; column: number }> = {
  'top-left': { row: 1, column: 1 },
  'top-right': { row: 1, column: 3 },
  left: { row: 2, column: 1 },
  center: { row: 2, column: 2 },
  right: { row: 2, column: 3 },
  'bottom-left': { row: 3, column: 1 },
  'bottom-right': { row: 3, column: 3 },
};

/**
 * 属性面板顶部的迷你画面：用与监视器、导出相同的版式画出这个图文（全部文字行都显示），
 * 同时是位置选择器——点画面上的落点把图文移过去，当前位置高亮。画面按项目画幅比例显示。
 */
export function GraphicPositionPreview({
  graphic,
  frame,
  disabled,
  onPosition,
}: {
  graphic: GraphicContent & { id: string };
  frame: { width: number; height: number };
  disabled: boolean;
  onPosition: (position: GraphicPosition) => void;
}) {
  const current = graphic.position ?? defaultPosition(graphic.template);
  // 预览里不看时间：从 0 开始、一直显示，所有文字行都已出现。
  const preview: EditGraphic = {
    ...graphic,
    startUs: 0,
    endUs: Number.MAX_SAFE_INTEGER,
    lines: graphic.lines.map((line) => ({ ...line, atUs: 0 })),
  };
  return (
    <div
      className="graphic-stage"
      style={{ aspectRatio: `${frame.width} / ${frame.height}` }}
      role="radiogroup"
      aria-label="图文位置"
    >
      <div className="graphic-stage-canvas">
        <ProgramGraphics
          graphics={[preview]}
          timeUs={0}
          width={frame.width}
          height={frame.height}
        />
      </div>
      <div className="graphic-stage-spots">
        {Object.entries(SPOTS).map(([position, spot]) => (
          <button
            key={position}
            type="button"
            role="radio"
            className="graphic-stage-spot"
            style={{ gridRow: spot.row, gridColumn: spot.column }}
            aria-checked={current === position}
            aria-label={`放在${GRAPHIC_POSITIONS[position as GraphicPosition]}`}
            title={GRAPHIC_POSITIONS[position as GraphicPosition]}
            disabled={disabled}
            onClick={() => onPosition(position as GraphicPosition)}
          >
            <span aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}
