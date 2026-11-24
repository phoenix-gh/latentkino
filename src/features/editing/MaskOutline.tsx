import { uiText } from '../../renderer/i18n/text';
import { useRef, useState } from 'react';
import { maskBox, type ClipMask } from './clip-mask';

/**
 * 节目监视器上选中片段的遮罩轮廓：按成片比例放在画面上，拖动移动遮罩中心。
 * 拖动时只移动轮廓（不重新生成遮罩图），松开时回报一次新位置，作为一步可撤销的修改。
 */
export function MaskOutline({
  mask,
  width,
  height,
  onMove,
}: {
  mask: ClipMask;
  width: number;
  height: number;
  onMove: (centerX: number, centerY: number) => void;
}) {
  const [dragCenter, setDragCenter] = useState<{ x: number; y: number }>();
  type DragStart = {
    pointerX: number;
    pointerY: number;
    x: number;
    y: number;
    w: number;
    h: number;
  };
  const start = useRef<DragStart | undefined>(undefined);
  const center = dragCenter ?? { x: mask.centerX, y: mask.centerY };
  const box = maskBox({ ...mask, centerX: center.x, centerY: center.y }, { width, height });
  // 圆角矩形的圆角按画面短边的比例换成轮廓自身宽高的百分比；圆和椭圆是 50%。
  const cornerPx = (mask.radius ?? 0) * Math.min(width, height);
  const radius =
    mask.shape === 'rounded'
      ? `${(cornerPx / (box.rx * 2)) * 100}% / ${(cornerPx / (box.ry * 2)) * 100}%`
      : '50%';

  function clamp(value: number) {
    return Math.min(1, Math.max(0, value));
  }

  return (
    <div
      className="edit-mask-outline"
      role="slider"
      aria-label={uiText('遮罩位置')}
      aria-valuetext={uiText(
        '水平 {0}%，垂直 {1}%',
        Math.round(center.x * 100),
        Math.round(center.y * 100),
      )}
      tabIndex={0}
      style={{
        left: `${((box.cx - box.rx) / width) * 100}%`,
        top: `${((box.cy - box.ry) / height) * 100}%`,
        width: `${((box.rx * 2) / width) * 100}%`,
        height: `${((box.ry * 2) / height) * 100}%`,
        borderRadius: radius,
      }}
      onPointerDown={(event) => {
        const stage = event.currentTarget.parentElement?.getBoundingClientRect();
        if (!stage) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = {
          pointerX: event.clientX,
          pointerY: event.clientY,
          x: mask.centerX,
          y: mask.centerY,
          w: stage.width,
          h: stage.height,
        };
        setDragCenter({ x: mask.centerX, y: mask.centerY });
      }}
      onPointerMove={(event) => {
        const origin = start.current;
        if (!origin) return;
        setDragCenter({
          x: clamp(origin.x + (event.clientX - origin.pointerX) / origin.w),
          y: clamp(origin.y + (event.clientY - origin.pointerY) / origin.h),
        });
      }}
      onPointerUp={() => {
        const moved = dragCenter;
        start.current = undefined;
        setDragCenter(undefined);
        if (moved && (moved.x !== mask.centerX || moved.y !== mask.centerY))
          onMove(Number(moved.x.toFixed(4)), Number(moved.y.toFixed(4)));
      }}
    />
  );
}
