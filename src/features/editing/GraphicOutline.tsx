import { uiText } from '../../renderer/i18n/text';
import { useRef } from 'react';
import { graphicBounds, type EditGraphic, type GraphicCenter } from './graphics';

/**
 * 选中图文的拖动框：盖在图文的外框上（监视器和属性面板的迷你画面共用），拖动改成自定义位置。
 * 拖动中通过 onPreview 实时回报中心，由外层把图文画到新位置；松开时 onMove 回报一次，
 * 作为一步可撤销的修改。中心夹在让整组图文不出画面的范围内，存下的值与看到的位置一致。
 */
export function GraphicOutline({
  graphic,
  width,
  height,
  label = uiText('图文位置'),
  onPreview,
  onMove,
}: {
  /** 已带拖动中位置的图文（外层用 onPreview 的值覆盖 center 后传回来）。 */
  graphic: EditGraphic;
  width: number;
  height: number;
  label?: string;
  onPreview: (center: GraphicCenter | undefined) => void;
  onMove: (center: GraphicCenter) => void;
}) {
  type DragStart = {
    pointerX: number;
    pointerY: number;
    center: GraphicCenter;
    stageWidth: number;
    stageHeight: number;
  };
  const start = useRef<DragStart | undefined>(undefined);
  const latest = useRef<GraphicCenter | undefined>(undefined);
  const bounds = graphicBounds(graphic, { width, height });
  if (!bounds) return null;
  // 中心的可用范围：整组图文留在画面内。
  const halfX = Math.min(0.5, bounds.width / 2 / width);
  const halfY = Math.min(0.5, bounds.height / 2 / height);
  const centerX = (bounds.left + bounds.width / 2) / width;
  const centerY = (bounds.top + bounds.height / 2) / height;

  function clampCenter(x: number, y: number): GraphicCenter {
    return {
      x: Number(Math.min(Math.max(x, halfX), 1 - halfX).toFixed(4)),
      y: Number(Math.min(Math.max(y, halfY), 1 - halfY).toFixed(4)),
    };
  }

  return (
    <div
      className="edit-graphic-outline"
      role="slider"
      aria-label={uiText(label)}
      aria-valuetext={uiText(
        '水平 {0}%，垂直 {1}%',
        Math.round(centerX * 100),
        Math.round(centerY * 100),
      )}
      tabIndex={0}
      style={{
        left: `${(bounds.left / width) * 100}%`,
        top: `${(bounds.top / height) * 100}%`,
        width: `${(bounds.width / width) * 100}%`,
        height: `${(bounds.height / height) * 100}%`,
      }}
      onPointerDown={(event) => {
        const stage = event.currentTarget.parentElement?.getBoundingClientRect();
        if (!stage) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = {
          pointerX: event.clientX,
          pointerY: event.clientY,
          center: { x: centerX, y: centerY },
          stageWidth: stage.width,
          stageHeight: stage.height,
        };
        latest.current = undefined;
      }}
      onPointerMove={(event) => {
        const origin = start.current;
        if (!origin) return;
        const next = clampCenter(
          origin.center.x + (event.clientX - origin.pointerX) / origin.stageWidth,
          origin.center.y + (event.clientY - origin.pointerY) / origin.stageHeight,
        );
        latest.current = next;
        onPreview(next);
      }}
      onPointerUp={() => {
        const moved = latest.current;
        start.current = undefined;
        latest.current = undefined;
        onPreview(undefined);
        if (moved) onMove(moved);
      }}
    />
  );
}
