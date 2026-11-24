import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type Konva from 'konva';
import { Stage, Layer, Image as StageImage, Rect, Text, Transformer } from 'react-konva';
import { MAX_LAYER_SIZE, type CanvasLayer, type GraphicCanvas } from './graphic-canvas';
import { uiText } from '../../renderer/i18n/text';
import { rectBox, snapMove, SNAP_SCREEN_PX, type SnapGuide } from '../../shared/cover/snap';

type Props = {
  canvas: GraphicCanvas;
  images: Map<string, HTMLImageElement>;
  contentRef: RefObject<Konva.Layer | null>;
  selectedId: string;
  snapping: boolean;
  onSelect: (id: string) => void;
  onChange: (layer: CanvasLayer) => void;
};

/** 内容层保持原始像素尺寸，选框单独绘制；应用时只读取内容层，保留透明区域。 */
export function GraphicCanvasStage({
  canvas,
  images,
  contentRef,
  selectedId,
  snapping,
  onSelect,
  onChange,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const [room, setRoom] = useState({ width: 1, height: 1 });
  const [inlineId, setInlineId] = useState('');
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const inlineInput = useRef<HTMLTextAreaElement>(null);
  const scale = Math.min(room.width / canvas.width, room.height / canvas.height);
  const selected = canvas.layers.find((item) => item.id === selectedId);
  const editing = selected?.id === inlineId && selected.kind === 'text' ? selected : undefined;
  useLayoutEffect(() => {
    if (inlineId) inlineInput.current?.select();
  }, [inlineId]);
  useLayoutEffect(() => {
    const host = viewport.current!;
    const observer = new ResizeObserver(() =>
      setRoom({ width: host.clientWidth, height: host.clientHeight }),
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = contentRef.current?.getChildren().find((child) => child.id() === selectedId);
    transformer.current?.nodes(node ? [node] : []);
    transformer.current?.forceUpdate();
  }, [canvas, selectedId, contentRef, images]);

  function dragLayer(event: Konva.KonvaEventObject<DragEvent>) {
    const layer = contentRef.current;
    if (!snapping || event.evt.altKey || !layer) {
      setGuides([]);
      return;
    }
    const node = event.target;
    const bounds = { relativeTo: layer, skipStroke: true, skipShadow: true };
    const others = layer
      .getChildren((child) => child !== node)
      .map((child) => rectBox(child.getClientRect(bounds)));
    const snap = snapMove({
      box: rectBox(node.getClientRect(bounds)),
      others,
      frame: canvas,
      threshold: SNAP_SCREEN_PX / scale,
    });
    node.position({ x: node.x() + snap.dx, y: node.y() + snap.dy });
    setGuides(snap.guides);
  }

  function commitTransform(item: CanvasLayer, node: Konva.Node) {
    const width = Math.min(MAX_LAYER_SIZE, Math.max(1, Math.round(item.width * node.scaleX())));
    const point = { x: Math.round(node.x()), y: Math.round(node.y()), width };
    const height =
      item.kind === 'line'
        ? Math.min(MAX_LAYER_SIZE, Math.max(1, Math.round(item.height * node.scaleY())))
        : undefined;
    node.scale({ x: 1, y: 1 });
    onChange(item.kind === 'line' ? { ...item, ...point, height: height! } : { ...item, ...point });
  }

  return (
    <div className="graphic-canvas-viewport" ref={viewport}>
      <div
        className="graphic-canvas-paper"
        style={{ width: canvas.width * scale, height: canvas.height * scale }}
      >
        <div
          style={{
            position: 'relative',
            width: canvas.width,
            height: canvas.height,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          <Stage
            width={canvas.width}
            height={canvas.height}
            onMouseDown={(event) => {
              if (event.target === event.target.getStage()) onSelect('');
            }}
          >
            <Layer ref={contentRef}>
              {canvas.layers.map((item) => {
                const common = {
                  id: item.id,
                  x: item.x,
                  y: item.y,
                  width: item.width,
                  draggable: true,
                  onPointerDown: () => onSelect(item.id),
                  onDragMove: dragLayer,
                  onDragEnd: (event: Konva.KonvaEventObject<DragEvent>) => {
                    setGuides([]);
                    onChange({
                      ...item,
                      x: Number(event.target.x().toFixed(2)),
                      y: Number(event.target.y().toFixed(2)),
                    });
                  },
                  onTransformEnd: (event: Konva.KonvaEventObject<Event>) =>
                    commitTransform(item, event.target),
                };
                if (item.kind === 'text')
                  return (
                    <Text
                      key={item.id}
                      {...common}
                      text={item.text}
                      fontFamily={item.font}
                      fontSize={item.size}
                      fontStyle={item.bold ? 'bold' : 'normal'}
                      fill={item.fill}
                      align={item.align}
                      wrap="char"
                      lineHeight={1.15}
                      onDblClick={() => setInlineId(item.id)}
                      onDblTap={() => setInlineId(item.id)}
                    />
                  );
                if (item.kind === 'line')
                  return <Rect key={item.id} {...common} height={item.height} fill={item.fill} />;
                return (
                  <StageImage
                    key={item.id}
                    {...common}
                    image={images.get(item.fileId)}
                    height={item.width / item.aspect}
                  />
                );
              })}
            </Layer>
            <Layer>
              <Transformer
                ref={transformer}
                rotateEnabled={false}
                flipEnabled={false}
                ignoreStroke
                anchorSize={8 / scale}
                borderStrokeWidth={1 / scale}
                enabledAnchors={
                  selected?.kind === 'text'
                    ? ['middle-left', 'middle-right']
                    : selected?.kind === 'image'
                      ? ['top-left', 'top-right', 'bottom-left', 'bottom-right']
                      : undefined
                }
                keepRatio={selected?.kind === 'image'}
              />
            </Layer>
          </Stage>
          {editing && (
            <textarea
              ref={inlineInput}
              autoFocus
              aria-label={uiText('画布文字')}
              className="graphic-canvas-inline"
              value={editing.text}
              maxLength={2000}
              rows={Math.max(1, editing.text.split('\n').length)}
              spellCheck={false}
              style={{
                left: editing.x,
                top: editing.y,
                width: editing.width,
                fontFamily: editing.font,
                fontSize: editing.size,
                fontWeight: editing.bold ? 700 : 400,
                color: editing.fill,
                textAlign: editing.align,
                minHeight: contentRef.current?.findOne('#' + editing.id)?.height(),
              }}
              onChange={(event) => onChange({ ...editing, text: event.target.value })}
              onBlur={() => setInlineId('')}
              onKeyDown={(event) => {
                if (
                  event.key === 'Escape' ||
                  (event.key === 'Enter' && (event.ctrlKey || event.metaKey))
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
            />
          )}
        </div>
        {snapping &&
          guides.map((guide) => (
            <span
              key={guide.orientation}
              aria-hidden="true"
              className={`graphic-canvas-guide ${guide.orientation}`}
              style={
                guide.orientation === 'vertical'
                  ? {
                      left:
                        guide.position === canvas.width
                          ? 'calc(100% - 1px)'
                          : guide.position * scale,
                    }
                  : {
                      top:
                        guide.position === canvas.height
                          ? 'calc(100% - 1px)'
                          : guide.position * scale,
                    }
              }
            />
          ))}
      </div>
    </div>
  );
}
