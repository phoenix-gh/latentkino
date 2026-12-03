import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { ProgramGraphics } from './ProgramGraphics';
import { GraphicOutline } from './GraphicOutline';
import {
  GRAPHIC_POSITIONS,
  defaultPosition,
  type EditGraphic,
  type GraphicCenter,
  type GraphicContent,
  type GraphicPosition,
} from './graphics';

// 迷你画面的最大高度（像素）；横屏画幅按属性栏宽度显示，一般到不了这个高度。
const MAX_STAGE_HEIGHT = 220;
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
 * 同时是位置选择器——点画面上的落点把图文移过去，当前位置高亮；也可以直接拖动图文放到任意位置
 * （自定义位置，此时没有落点高亮）。画面按项目画幅比例显示。
 */
export function GraphicPositionPreview({
  graphic,
  frame,
  disabled,
  onPosition,
  onMove,
}: {
  graphic: GraphicContent & { id: string };
  frame: { width: number; height: number };
  disabled: boolean;
  onPosition: (position: GraphicPosition) => void;
  onMove: (center: GraphicCenter) => void;
}) {
  // 拖动中的中心；松开后由属性面板写回图文。
  const [dragCenter, setDragCenter] = useState<GraphicCenter>();
  const center = dragCenter ?? graphic.center;
  const current = center ? undefined : (graphic.position ?? defaultPosition(graphic.template));
  // 预览里不看时间：文字图文全部文字行都已出现；动态图文固定取 50% 代表帧，避免停在首帧过淡或未展开。
  const motionDurationUs =
    graphic.motion &&
    'startUs' in graphic &&
    'endUs' in graphic &&
    typeof graphic.startUs === 'number' &&
    typeof graphic.endUs === 'number' &&
    graphic.endUs > graphic.startUs
      ? graphic.endUs - graphic.startUs
      : 3_000_000;
  const preview: EditGraphic = {
    ...graphic,
    center,
    startUs: 0,
    endUs: graphic.motion ? motionDurationUs : Number.MAX_SAFE_INTEGER,
    lines: graphic.lines.map((line) => ({ ...line, atUs: 0 })),
  };
  const previewTimeUs = graphic.motion ? Math.round(motionDurationUs * 0.5) : 0;
  return (
    <div
      className="graphic-stage"
      style={{
        aspectRatio: `${frame.width} / ${frame.height}`,
        // 竖屏等高画幅限制高度，按比例收窄并居中，避免迷你画面占满属性栏。
        width: `min(100%, ${Math.round((MAX_STAGE_HEIGHT * frame.width) / frame.height)}px)`,
      }}
      role="radiogroup"
      aria-label={uiText('图文位置')}
    >
      <div className="graphic-stage-canvas">
        <ProgramGraphics
          graphics={[preview]}
          timeUs={previewTimeUs}
          width={frame.width}
          height={frame.height}
        />
      </div>
      {!disabled && (
        <GraphicOutline
          graphic={preview}
          width={frame.width}
          height={frame.height}
          label={uiText('拖动图文位置')}
          onPreview={setDragCenter}
          onMove={onMove}
        />
      )}
      <div className="graphic-stage-spots">
        {Object.entries(SPOTS).map(([position, spot]) => (
          <button
            key={position}
            type="button"
            role="radio"
            className="graphic-stage-spot"
            style={{ gridRow: spot.row, gridColumn: spot.column }}
            aria-checked={current === position}
            aria-label={uiText('放在{0}', GRAPHIC_POSITIONS[position as GraphicPosition])}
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
