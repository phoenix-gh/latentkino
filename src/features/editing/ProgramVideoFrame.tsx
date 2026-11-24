import { useRef, useState, type PointerEvent, type PropsWithChildren } from 'react';
import { uiText } from '../../renderer/i18n/text';
import type { VideoSpec } from '../../shared/domain';
import { DEFAULT_CANVAS, videoRect, type OutputCanvas } from './output-canvas';

/** 视频轨、转场和遮罩共用制作画面的坐标；外层输出画布上的字幕和图文独立定位。 */
export function ProgramVideoFrame({
  source,
  frame,
  canvas = DEFAULT_CANVAS,
  background,
  onMove,
  children,
}: PropsWithChildren<{
  source: VideoSpec;
  frame: VideoSpec;
  canvas?: OutputCanvas;
  background?: string;
  onMove?: (canvas: OutputCanvas) => void;
}>) {
  const [draft, setDraft] = useState<OutputCanvas>();
  const drag = useRef<
    | { clientX: number; clientY: number; roomX: number; roomY: number; canvas: OutputCanvas }
    | undefined
  >(undefined);
  const rect = videoRect(source, frame, draft ?? canvas);
  const canMove = !!onMove && (rect.width !== frame.width || rect.height !== frame.height);
  function begin(event: PointerEvent<HTMLDivElement>) {
    const stage = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!canMove || !stage || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      roomX: stage.width * (1 - rect.width / frame.width),
      roomY: stage.height * (1 - rect.height / frame.height),
      canvas,
    };
  }
  function position(event: PointerEvent<HTMLDivElement>) {
    const origin = drag.current;
    if (!origin || !event.isPrimary) return;
    const align = (start: number, delta: number, room: number) =>
      room ? Math.max(0, Math.min(1, Math.round((start + delta / room) * 100) / 100)) : start;
    return {
      ...origin.canvas,
      x: align(origin.canvas.x, event.clientX - origin.clientX, origin.roomX),
      y: align(origin.canvas.y, event.clientY - origin.clientY, origin.roomY),
    };
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const next = position(event);
    cancel();
    if (next && (next.x !== canvas.x || next.y !== canvas.y)) onMove?.(next);
  }
  function cancel() {
    drag.current = undefined;
    setDraft(undefined);
  }
  return (
    <div
      className="edit-video-frame"
      data-movable={canMove}
      title={canMove ? uiText('拖动视频画面调整位置') : undefined}
      style={{
        left: `${(rect.left / frame.width) * 100}%`,
        top: `${(rect.top / frame.height) * 100}%`,
        width: `${(rect.width / frame.width) * 100}%`,
        height: `${(rect.height / frame.height) * 100}%`,
        background,
      }}
      onPointerDown={begin}
      onPointerMove={(event) => {
        if (drag.current) setDraft(position(event));
      }}
      onPointerUp={finish}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
    >
      {children}
    </div>
  );
}
