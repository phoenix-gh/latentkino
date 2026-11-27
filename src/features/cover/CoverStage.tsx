/**
 * 封面画布（Konva）：画底图和元素，负责选中、拖动、变换框、框选、对齐参考线和行内改字。
 *
 * - 元素数据由页面持有；画布只在一次拖动或变换结束时通过 onCommit 交回改动，正好是一步撤销。
 * - 点组合里的元素选中整组；Shift/Ctrl 点击加减选；双击只选这一个，文字元素同时进入行内编辑。
 * - 多选和组合只允许等比缩放与旋转（只有四角手柄）；按住 Shift 旋转每次 15°。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type Konva from 'konva';
import { Image as KonvaImage, Layer, Line, Rect, Shape, Stage, Transformer } from 'react-konva';
import {
  coverFrameScale,
  rectBox,
  resolveCoverElements,
  SNAP_SCREEN_PX,
  snapMove,
  type CoverElementPatch,
  type CoverTemplate,
  type CoverTextElement,
  type SnapBox,
  type SnapGuide,
  type VideoCover,
} from '../../shared/cover';
import { coverFont, ensureCoverFonts } from './cover-fonts';
import { useCoverImages } from './cover-images';
import {
  collectTitleGroupIds,
  isPortraitCoverFrame,
  nodeAttrsToElement,
  type CoverFrameContext,
} from './node-attrs';
import {
  backgroundRect,
  createCanvasMeasure,
  paintCoverElement,
  prepareCoverElements,
  type PreparedCoverElement,
} from './paint';

type Frame = { width: number; height: number };
type PreparedText = PreparedCoverElement & { element: CoverTextElement };

/** 右下角平台时长标签区（相对画面宽高），只提示不阻止。 */
const RESERVED = { left: 0.82, top: 0.86 };
const ALL_SNAPS = Array.from({ length: 24 }, (_, index) => index * 15);
const RIGHT_ANGLES = [0, 90, 180, 270];
const CORNER_ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/**
 * 画布高度上限：不超过中栏的 2/3，并给同栏其他部分留够空间
 * （有 min-height 的如“标题与简介”按最小高度算，其余按实际高度算，再加上间距）。
 */
function stageHeightLimit(column: HTMLElement, wrapper: HTMLElement) {
  const siblings = [...column.children].filter((child) => child !== wrapper) as HTMLElement[];
  const reserved = siblings.reduce((sum, child) => {
    const minHeight = parseFloat(getComputedStyle(child).minHeight);
    return sum + (minHeight > 0 ? minHeight : child.offsetHeight);
  }, 0);
  const gaps = (parseFloat(getComputedStyle(column).rowGap) || 0) * siblings.length;
  const border = 2;
  return Math.max(
    0,
    Math.floor(
      Math.min((column.clientHeight * 2) / 3, column.clientHeight - reserved - gaps - border),
    ),
  );
}

/** 预览高度不超过同样宽度下 16:9 画面的高度：切到 4:3 时画布变窄而不是变高，不挤占下方。 */
const WIDEST_HEIGHT_RATIO = 9 / 16;

/** 适应模式的缩放：宽度放得下，高度不超过 16:9 时的高度，也不超过中栏上限，取最小。 */
function fitScale(room: { width: number; maxHeight: number }, frame: Frame) {
  if (!room.width) return 0.5;
  const heightCap = room.width * WIDEST_HEIGHT_RATIO;
  const maxHeight = room.maxHeight ? Math.min(room.maxHeight, heightCap) : heightCap;
  return Math.min(room.width / frame.width, maxHeight / frame.height);
}

export interface CoverStageProps {
  /** 迁移后的模板与封面。 */
  template: CoverTemplate;
  cover: VideoCover;
  backgroundFileId?: string;
  frame: Frame;
  zoom: 'fit' | number;
  selected: string[];
  groups: string[][];
  onSelect: (ids: string[]) => void;
  /** 一次拖动或变换结束时调用一次。 */
  onCommit: (patches: Record<string, CoverElementPatch>) => void;
  /** 行内改字结束。 */
  onEditText: (id: string, text: string) => void;
  onError: (message: string) => void;
}

export function CoverStage(props: CoverStageProps) {
  const { template, cover, frame, selected, groups, onSelect, onCommit } = props;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const layerRef = useRef<Konva.Layer>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const dragStart = useRef<Map<string, { x: number; y: number }>>(new Map());
  // 用户实际抓住的元素。多个节点挂在变换框上时 Konva 会给每个节点都发拖动事件，只认这一个。
  const dragLeader = useRef<string | undefined>(undefined);
  const marqueeStart = useRef<{ x: number; y: number } | undefined>(undefined);
  /** 画布可用的宽度，以及高度上限（所在中栏高度的 2/3；中栏高度不固定时为 0，不限高）。 */
  const [room, setRoom] = useState({ width: 0, maxHeight: 0 });
  const [fontsVersion, setFontsVersion] = useState(0);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [marquee, setMarquee] = useState<SnapBox>();
  const [editing, setEditing] = useState<{
    id: string;
    text: string;
    uppercase: boolean;
  }>();

  const measure = useMemo(() => createCanvasMeasure(), []);
  const resolved = resolveCoverElements(template, cover);
  const imageIds = resolved.flatMap(({ element }) =>
    element.kind === 'image' ? [element.fileId] : [],
  );
  const { images, failed } = useCoverImages([
    ...(props.backgroundFileId ? [props.backgroundFileId] : []),
    ...imageIds,
  ]);
  const background = props.backgroundFileId ? images.get(props.backgroundFileId) : undefined;
  const prepared = prepareCoverElements({ template, cover, frame, measure, images });
  const frameContext: CoverFrameContext = {
    layout: cover.layout,
    titleGroupIds: collectTitleGroupIds(template, cover),
  };
  const frameScale = coverFrameScale(frame);
  const viewScale = props.zoom === 'fit' ? fitScale(room, frame) : props.zoom;
  const multi = selected.length > 1;
  // 每次渲染按当前缩放重新计算输入框位置，窗口大小或缩放变化时也跟得上。
  const editingItem = editing
    ? (prepared.find((item) => item.element.id === editing.id && item.element.kind === 'text') as
        PreparedText | undefined)
    : undefined;
  const fontKey = resolved
    .flatMap(({ element }) =>
      element.kind === 'text' ? [`${element.style.font}|${element.style.fontFileId ?? ''}`] : [],
    )
    .sort()
    .join(',');

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const column = wrapper.parentElement;
    const measure = () =>
      setRoom({
        width: wrapper.clientWidth,
        // 只有中栏高度由窗口决定时（宽屏满屏布局，CSS 设 --cover-stage-limit: 1）才按高度限；
        // 否则中栏高度随画布变化，按它限高会越缩越小。
        maxHeight:
          column && getComputedStyle(column).getPropertyValue('--cover-stage-limit').trim() === '1'
            ? stageHeightLimit(column, wrapper)
            : 0,
      });
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    if (column) observer.observe(column);
    return () => observer.disconnect();
  }, []);

  // 字体加载完成后重画；导入字体加载失败时提示（预览退回系统字体，导出会被拦下）。
  useEffect(() => {
    let cancelled = false;
    ensureCoverFonts(resolved.map((item) => item.element))
      .then(() => !cancelled && setFontsVersion((version) => version + 1))
      .catch((error: Error) => !cancelled && props.onError(error.message));
    return () => {
      cancelled = true;
    };
  }, [fontKey]);

  useEffect(() => {
    for (const fileId of failed)
      if (fileId === props.backgroundFileId) props.onError(uiText('封面底图加载失败。'));
  }, [failed]);

  useEffect(() => {
    const track = (event: KeyboardEvent) => setShiftHeld(event.shiftKey);
    window.addEventListener('keydown', track);
    window.addEventListener('keyup', track);
    return () => {
      window.removeEventListener('keydown', track);
      window.removeEventListener('keyup', track);
    };
  }, []);

  // 变换框跟随选中元素。
  useEffect(() => {
    const transformer = transformerRef.current;
    const stage = stageRef.current;
    if (!transformer || !stage) return;
    const nodes = selected.flatMap((id) => {
      const node = stage.findOne(`#${id}`);
      return node ? [node] : [];
    });
    transformer.nodes(nodes);
    transformer.getLayer()?.batchDraw();
  });

  // E2E 通过它取元素与手柄的屏幕坐标；只是一个引用，不影响功能。
  useEffect(() => {
    (window as unknown as { __coverStage?: Konva.Stage }).__coverStage =
      stageRef.current ?? undefined;
  });

  /** 元素所在的组；不在组里时就是它自己。 */
  function unitOf(id: string) {
    return groups.find((group) => group.includes(id)) ?? [id];
  }

  function pressElement(event: Konva.KonvaEventObject<MouseEvent | TouchEvent>, id: string) {
    event.cancelBubble = true;
    const unit = unitOf(id);
    const native = event.evt as MouseEvent;
    if (native.shiftKey || native.ctrlKey || native.metaKey) {
      const removing = unit.every((member) => selected.includes(member));
      onSelect(
        removing
          ? selected.filter((member) => !unit.includes(member))
          : [...selected, ...unit.filter((member) => !selected.includes(member))],
      );
      return;
    }
    if (!unit.every((member) => selected.includes(member))) onSelect(unit);
  }

  /** 双击：只选这一个元素；文字元素在原位出现输入框。 */
  function doubleClickElement(id: string) {
    onSelect([id]);
    const item = prepared.find((entry) => entry.element.id === id);
    const node = stageRef.current?.findOne(`#${id}`);
    if (!item || item.element.kind !== 'text' || !node) return;
    const headline = item.element.role === 'headline';
    setEditing({
      id,
      text: headline ? cover.headline.text : item.element.text,
      uppercase: headline,
    });
  }

  /**
   * 行内输入框与画布上的文字同位置、同样式（字体、字号、颜色、描边、阴影、底块、对齐、旋转），
   * 编辑时原文字和变换框隐藏，看起来就是直接在画面上改字。
   */
  function inlineEditorStyle(item: PreparedText): CSSProperties {
    const { element, attrs } = item;
    const style = element.style;
    const fontSize = (item.layout?.fontSize ?? style.fontSize * frameScale) * viewScale;
    // 内边距含露在字外的描边，文字起点与画布一致。
    const padding = ((item.layout?.padding ?? 0) + (item.layout?.inset ?? 0)) * viewScale;
    // 宽度固定为画布上文字框的宽度（多留 2px 防止浏览器测量误差提前折行），
    // 这样按同样的宽度折行；没设最大宽度的文字不折行，随输入变宽。
    const wraps = !!element.maxWidth;
    return {
      left: attrs.x * viewScale,
      top: attrs.y * viewScale,
      ...(wraps ? { width: attrs.width * viewScale + 2 } : { minWidth: attrs.width * viewScale }),
      minHeight: attrs.height * viewScale,
      whiteSpace: wraps ? 'pre-wrap' : 'pre',
      padding,
      transform: `translate(-50%, -50%) rotate(${element.rotation}deg) skew(${element.skewX}deg, ${element.skewY}deg) scale(${element.scaleX}, ${element.scaleY})`,
      font: coverFont(style, fontSize),
      lineHeight: style.lineHeight,
      color: style.fill,
      textAlign: style.align,
      WebkitTextStroke:
        style.strokeWidth > 0 ? `${fontSize * style.strokeWidth * 2}px ${style.stroke}` : undefined,
      textShadow: style.shadow
        ? `0 ${fontSize * 0.05}px ${fontSize * 0.08}px rgba(0, 0, 0, 0.45)`
        : 'none',
      backgroundColor: element.background?.fill ?? 'transparent',
      borderRadius: (element.background?.radius ?? 0) * frameScale * viewScale,
      textTransform: item.element.role === 'headline' ? 'uppercase' : 'none',
    };
  }

  function finishEditing(save: boolean) {
    if (editing && save)
      props.onEditText(editing.id, editing.uppercase ? editing.text.toUpperCase() : editing.text);
    setEditing(undefined);
  }

  function startDrag(id: string) {
    if (dragLeader.current) return;
    dragLeader.current = id;
    const stage = stageRef.current!;
    const moving = selected.includes(id) ? selected : unitOf(id);
    dragStart.current = new Map(
      moving.flatMap((member) => {
        const node = stage.findOne(`#${member}`);
        return node ? [[member, { x: node.x(), y: node.y() }] as const] : [];
      }),
    );
  }

  /** 拖动中：吸附画布与其他元素，并让多选的其他元素跟着平移。 */
  function dragMove(event: Konva.KonvaEventObject<DragEvent>, id: string) {
    const stage = stageRef.current!;
    const node = event.target;
    const start = dragStart.current.get(id);
    if (!start || id !== dragLeader.current) return;
    const layer = layerRef.current!;
    const box = rectBox(node.getClientRect({ relativeTo: layer }));
    const others = prepared
      .filter((item) => !dragStart.current.has(item.element.id))
      .flatMap((item) => {
        const other = stage.findOne(`#${item.element.id}`);
        return other ? [rectBox(other.getClientRect({ relativeTo: layer }))] : [];
      });
    const snap = snapMove({ box, others, frame, threshold: SNAP_SCREEN_PX / viewScale });
    node.x(node.x() + snap.dx);
    node.y(node.y() + snap.dy);
    setGuides(snap.guides);
    const dx = node.x() - start.x;
    const dy = node.y() - start.y;
    for (const [member, origin] of dragStart.current) {
      if (member === id) continue;
      stage.findOne(`#${member}`)?.position({ x: origin.x + dx, y: origin.y + dy });
    }
  }

  function dragEnd(id: string) {
    if (id !== dragLeader.current) return;
    dragLeader.current = undefined;
    const stage = stageRef.current!;
    const patches: Record<string, CoverElementPatch> = {};
    for (const member of dragStart.current.keys()) {
      const node = stage.findOne(`#${member}`);
      const item = prepared.find((entry) => entry.element.id === member);
      if (!node) continue;
      const { x, y } = nodeAttrsToElement(
        { x: node.x(), y: node.y(), rotation: 0, scaleX: 1, scaleY: 1 },
        frame,
        item?.element,
        frameContext,
      );
      patches[member] = { x, y };
    }
    dragStart.current = new Map();
    setGuides([]);
    onCommit(patches);
  }

  function transformEnd() {
    const patches: Record<string, CoverElementPatch> = {};
    for (const node of transformerRef.current?.nodes() ?? []) {
      const item = prepared.find((entry) => entry.element.id === node.id());
      patches[node.id()] = nodeAttrsToElement(
        {
          x: node.x(),
          y: node.y(),
          rotation: node.rotation(),
          scaleX: node.scaleX(),
          scaleY: node.scaleY(),
        },
        frame,
        item?.element,
        frameContext,
      );
    }
    onCommit(patches);
  }

  /** 画面坐标（未缩放）下的指针位置。 */
  function pointer() {
    const position = stageRef.current!.getPointerPosition()!;
    return { x: position.x / viewScale, y: position.y / viewScale };
  }

  function pressEmpty(event: Konva.KonvaEventObject<MouseEvent>) {
    if (event.target.findAncestor('Transformer')) return;
    marqueeStart.current = pointer();
  }

  function moveMarquee() {
    const start = marqueeStart.current;
    if (!start) return;
    const current = pointer();
    setMarquee({
      left: Math.min(start.x, current.x),
      right: Math.max(start.x, current.x),
      top: Math.min(start.y, current.y),
      bottom: Math.max(start.y, current.y),
    });
  }

  /** 松开：拖出的框选中相交的元素；只是点了一下空白处就取消选中。 */
  function releaseMarquee() {
    const start = marqueeStart.current;
    marqueeStart.current = undefined;
    if (!start) return;
    const box = marquee;
    setMarquee(undefined);
    if (!box || box.right - box.left < 3 || box.bottom - box.top < 3) {
      onSelect([]);
      return;
    }
    const stage = stageRef.current!;
    const layer = layerRef.current!;
    const hits = prepared
      .filter((item) => {
        const node = stage.findOne(`#${item.element.id}`);
        if (!node) return false;
        const rect = rectBox(node.getClientRect({ relativeTo: layer }));
        return (
          rect.left < box.right &&
          box.left < rect.right &&
          rect.top < box.bottom &&
          box.top < rect.bottom
        );
      })
      .flatMap((item) => unitOf(item.element.id));
    onSelect([...new Set(hits)]);
  }

  return (
    <div
      ref={wrapperRef}
      className={`cover-stage${props.zoom === 'fit' ? '' : ' zoomed'}`}
      style={props.zoom === 'fit' || !room.maxHeight ? undefined : { maxHeight: room.maxHeight }}
      role="img"
      aria-label={uiText('封面预览')}
    >
      {/* 与画布同样大小的定位容器：画布在外框里居中时，行内输入框仍按画布坐标定位。 */}
      <div
        className="cover-stage-frame"
        style={{ width: frame.width * viewScale, height: frame.height * viewScale }}
      >
        <Stage
          ref={stageRef}
          width={frame.width * viewScale}
          height={frame.height * viewScale}
          scaleX={viewScale}
          scaleY={viewScale}
          onMouseDown={pressEmpty}
          onMouseMove={moveMarquee}
          onMouseUp={releaseMarquee}
        >
          <Layer ref={layerRef} key={fontsVersion}>
            {background ? (
              <KonvaImage
                image={background}
                {...backgroundRect(background, frame)}
                listening={false}
              />
            ) : (
              <Rect
                width={frame.width}
                height={frame.height}
                listening={false}
                fillLinearGradientStartPoint={{ x: 0, y: 0 }}
                fillLinearGradientEndPoint={{ x: frame.width, y: frame.height }}
                fillLinearGradientColorStops={[0, '#1f2a44', 1, '#3b1f4a']}
              />
            )}
            {!isPortraitCoverFrame(frame) && (
              <Rect
                x={frame.width * RESERVED.left}
                y={frame.height * RESERVED.top}
                width={frame.width * (1 - RESERVED.left)}
                height={frame.height * (1 - RESERVED.top)}
                stroke="rgba(255,255,255,0.45)"
                strokeWidth={1 / viewScale}
                dash={[6 / viewScale, 4 / viewScale]}
                listening={false}
              />
            )}
            {prepared.map((item) => (
              <Shape
                key={item.element.id}
                id={item.element.id}
                name="cover-element"
                {...item.attrs}
                visible={editing?.id !== item.element.id}
                draggable
                sceneFunc={(context) => paintCoverElement(context._context, item, frameScale)}
                hitFunc={(context, shape) => {
                  context.beginPath();
                  context.rect(0, 0, item.attrs.width, item.attrs.height);
                  context.closePath();
                  context.fillStrokeShape(shape);
                }}
                onMouseDown={(event) => pressElement(event, item.element.id)}
                onTap={(event) => pressElement(event, item.element.id)}
                onDblClick={() => doubleClickElement(item.element.id)}
                onDragStart={() => startDrag(item.element.id)}
                onDragMove={(event) => dragMove(event, item.element.id)}
                onDragEnd={() => dragEnd(item.element.id)}
                onTransformEnd={transformEnd}
              />
            ))}
            {guides.map((guide, index) => (
              <Line
                key={index}
                points={
                  guide.orientation === 'vertical'
                    ? [guide.position, 0, guide.position, frame.height]
                    : [0, guide.position, frame.width, guide.position]
                }
                stroke="#ff3ea5"
                strokeWidth={1 / viewScale}
                listening={false}
              />
            ))}
            {marquee && (
              <Rect
                x={marquee.left}
                y={marquee.top}
                width={marquee.right - marquee.left}
                height={marquee.bottom - marquee.top}
                fill="rgba(59,130,246,0.12)"
                stroke="rgba(59,130,246,0.8)"
                strokeWidth={1 / viewScale}
                listening={false}
              />
            )}
            <Transformer
              ref={transformerRef}
              visible={!editing}
              flipEnabled={false}
              keepRatio
              shiftBehavior={multi ? 'none' : 'default'}
              enabledAnchors={multi ? CORNER_ANCHORS : undefined}
              rotationSnaps={shiftHeld ? ALL_SNAPS : RIGHT_ANGLES}
              rotationSnapTolerance={shiftHeld ? 7.5 : 3}
              boundBoxFunc={(oldBox, newBox) =>
                Math.abs(newBox.width) < 5 || Math.abs(newBox.height) < 5 ? oldBox : newBox
              }
            />
          </Layer>
        </Stage>
        {editing && editingItem && (
          <textarea
            className="cover-inline-editor"
            aria-label={uiText('编辑文字')}
            autoFocus
            style={inlineEditorStyle(editingItem)}
            value={editing.text}
            onChange={(event) => setEditing({ ...editing, text: event.target.value })}
            onBlur={() => finishEditing(true)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') finishEditing(false);
              if (event.key === 'Enter' && event.ctrlKey) finishEditing(true);
            }}
          />
        )}
      </div>
    </div>
  );
}
