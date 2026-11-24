import { uiText } from './i18n/text';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { Button } from '../components/ui/button';
import './image-viewer.css';

type ImageView = { scale: number; x: number; y: number };

const FIT_VIEW: ImageView = { scale: 1, x: 0, y: 0 };
const MIN_SCALE = 0.25;
const MAX_SCALE = 5;

/** 所有大图预览共用适应窗口、光标位置缩放和拖动查看。 */
export function ImageViewer({ src, alt = uiText('图片预览') }: { src: string; alt?: string }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [view, setView] = useState<ImageView>(FIT_VIEW);
  const [dragging, setDragging] = useState(false);

  const zoom = useCallback((factor: number, anchorX = 0, anchorY = 0) => {
    setView((previous) => {
      const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, previous.scale * factor));
      const ratio = scale / previous.scale;
      return {
        scale,
        x: anchorX - (anchorX - previous.x) * ratio,
        y: anchorY - (anchorY - previous.y) * ratio,
      };
    });
  }, []);

  useEffect(() => {
    setView(FIT_VIEW);
  }, [src]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      const bounds = viewport!.getBoundingClientRect();
      const x = event.clientX - bounds.left - bounds.width / 2;
      const y = event.clientY - bounds.top - bounds.height / 2;
      zoom(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * 0.002), x, y);
    }
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', handleWheel);
  }, [zoom]);

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    // 阻止浏览器启动图片拖放或选中文字，拖动只用于移动当前预览。
    event.preventDefault();
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    setView((previous) => ({ ...previous, x: previous.x + deltaX, y: previous.y + deltaY }));
  }

  function stopDrag() {
    dragRef.current = null;
    setDragging(false);
  }

  return (
    <div className="image-viewer">
      <div
        ref={viewportRef}
        className="image-viewer-viewport"
        data-dragging={dragging || undefined}
        data-scale={view.scale.toFixed(3)}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onLostPointerCapture={stopDrag}
        onDragStart={(event) => event.preventDefault()}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        />
      </div>
      <div className="image-viewer-toolbar" aria-label={uiText('图片缩放')}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={uiText('缩小图片')}
          title={uiText('缩小图片')}
          onClick={() => zoom(1 / 1.25)}
          disabled={view.scale <= MIN_SCALE}
        >
          <Minus />
        </Button>
        <span aria-label={uiText('缩放比例')}>{Math.round(view.scale * 100)}%</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={uiText('放大图片')}
          title={uiText('放大图片')}
          onClick={() => zoom(1.25)}
          disabled={view.scale >= MAX_SCALE}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setView(FIT_VIEW)}
          title={uiText('恢复适合窗口大小')}
        >
          <Maximize2 />
          {uiText('适应窗口')}
        </Button>
      </div>
    </div>
  );
}
