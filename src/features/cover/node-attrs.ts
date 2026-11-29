/**
 * 元素与 Konva 节点属性互换：节点以元素中心为原点（offset 为宽高一半），旋转缩放都绕中心；
 * 斜切存角度，Konva 用切变系数（tan）。预览、交互回写与导出共用同一套坐标换算。
 *
 * 竖版画幅（如视频号 3:4，1080×1440）下，元素尺寸按 coverFrameScale（0.5625）缩放，
 * 若仍按 y × frame.height 线性放大，纵向间距会相对字号被拉大 2.37 倍并把文字拆散到主体上。
 * 因此竖版下按角标贴顶、内置文字块随版式贴顶或贴底，以 1080 × scale 保持紧凑纵向比例，
 * 并在底部横排时补回 16:9 为右下角时长区预留的偏左位移，让文字块在竖版中水平居中。
 */
import {
  COVER_SIZE,
  coverFrameScale,
  coverGroups,
  type CoverElement,
  type CoverLayoutId,
  type CoverTemplate,
  type CoverTextRole,
  type VideoCover,
} from '../../shared/cover';

type Frame = { width: number; height: number };

export interface CoverFrameContext {
  /** 封面版式：竖版画幅下决定内置文字块贴顶或贴底，以及是否水平居中。 */
  layout?: CoverLayoutId;
  /** 与内置文字块同组的元素 id，竖版下共用同一套锚点与水平补偿，避免组合错位。 */
  titleGroupIds?: ReadonlySet<string>;
  /** 独立 3:4 竖版方案：坐标本身已按 3:4 画幅记录，直接按画幅宽高映射，不做 16:9 适配补偿。 */
  nativePortrait?: boolean;
}

export interface CoverNodeAttrs {
  x: number;
  y: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  skewY: number;
}

const TITLE_ROLES = new Set<CoverTextRole>(['brand', 'subtitle', 'headline']);
/**
 * 16:9 底部横排为避开右下角平台时长区，文字区中心设在 0.42（0.04 + 0.76 / 2）。
 * 3:4 竖版没有右下角时长区，补偿 +0.08 使底部文字块在竖版中水平居中。
 */
const PORTRAIT_BOTTOM_OFFSET_X = 0.08;
/** 竖版画幅上下边缘留白比例，避免角标和底排标题紧贴卡片圆角边缘。 */
const PORTRAIT_EDGE_INSET_RATIO = 0.015;

type ElementRoleHint = Pick<CoverElement, 'id' | 'kind'> & { role?: CoverTextRole };

interface FrameAxisTransform {
  offsetX: number;
  anchorY: 'top' | 'bottom' | 'stretch';
  scaledHeight: number;
  insetY: number;
}

function shear(degrees: number) {
  return degrees ? Math.tan((degrees * Math.PI) / 180) : 0;
}

function isTitleRole(element: CoverElement): boolean {
  return element.kind === 'text' && !!element.role && TITLE_ROLES.has(element.role);
}

/** 是否为竖版画幅（如视频号 3:4）。 */
export function isPortraitCoverFrame(frame: Frame): boolean {
  return frame.height > frame.width;
}

/** 收集与内置标题文字块（品牌标题、副标题、本集标题）同组的元素 id。 */
export function collectTitleGroupIds(
  template: CoverTemplate,
  cover: VideoCover,
): ReadonlySet<string> {
  const allElements = [...(template.elements ?? []), ...(cover.elements ?? [])];
  const titleIds = new Set(allElements.filter(isTitleRole).map((element) => element.id));
  const groups = coverGroups(
    template,
    cover,
    allElements.map((element) => element.id),
  );
  for (const group of groups) {
    if (group.some((id) => titleIds.has(id))) {
      for (const id of group) {
        titleIds.add(id);
      }
    }
  }
  return titleIds;
}

function frameAxisTransform(
  element: ElementRoleHint | undefined,
  frame: Frame,
  context?: CoverFrameContext,
): FrameAxisTransform {
  const scaledHeight = COVER_SIZE.height * coverFrameScale(frame);
  if (!isPortraitCoverFrame(frame) || !element || context?.nativePortrait) {
    return { offsetX: 0, anchorY: 'stretch', scaledHeight, insetY: 0 };
  }
  const insetY = frame.height * PORTRAIT_EDGE_INSET_RATIO;
  if (element.kind === 'text' && element.role === 'badge') {
    return { offsetX: 0, anchorY: 'top', scaledHeight, insetY };
  }
  const inTitleBlock =
    (element.kind === 'text' && !!element.role && TITLE_ROLES.has(element.role)) ||
    !!context?.titleGroupIds?.has(element.id);
  if (!inTitleBlock) {
    return { offsetX: 0, anchorY: 'stretch', scaledHeight, insetY: 0 };
  }
  const layout = context?.layout ?? 'bottom';
  if (layout === 'top') {
    return { offsetX: 0, anchorY: 'top', scaledHeight, insetY };
  }
  return {
    offsetX: layout === 'bottom' ? PORTRAIT_BOTTOM_OFFSET_X : 0,
    anchorY: 'bottom',
    scaledHeight,
    insetY,
  };
}

function elementToFramePoint(
  element: CoverElement,
  frame: Frame,
  context?: CoverFrameContext,
): { x: number; y: number } {
  const transform = frameAxisTransform(element, frame, context);
  const x = (element.x + transform.offsetX) * frame.width;
  if (transform.anchorY === 'top') {
    return { x, y: transform.insetY + element.y * transform.scaledHeight };
  }
  if (transform.anchorY === 'bottom') {
    return {
      x,
      y: frame.height - transform.insetY - (1 - element.y) * transform.scaledHeight,
    };
  }
  return { x, y: element.y * frame.height };
}

function frameToElementPoint(
  point: { x: number; y: number },
  frame: Frame,
  element?: ElementRoleHint,
  context?: CoverFrameContext,
): { x: number; y: number } {
  const transform = frameAxisTransform(element, frame, context);
  const x = point.x / frame.width - transform.offsetX;
  if (transform.anchorY === 'top') {
    return { x, y: (point.y - transform.insetY) / transform.scaledHeight };
  }
  if (transform.anchorY === 'bottom') {
    return {
      x,
      y: 1 - (frame.height - transform.insetY - point.y) / transform.scaledHeight,
    };
  }
  return { x, y: point.y / frame.height };
}

export function elementNodeAttrs(
  size: { width: number; height: number },
  element: CoverElement,
  frame: Frame,
  context?: CoverFrameContext,
): CoverNodeAttrs {
  const position = elementToFramePoint(element, frame, context);
  return {
    x: position.x,
    y: position.y,
    width: size.width,
    height: size.height,
    offsetX: size.width / 2,
    offsetY: size.height / 2,
    rotation: element.rotation,
    scaleX: element.scaleX,
    scaleY: element.scaleY,
    skewX: shear(element.skewX),
    skewY: shear(element.skewY),
  };
}

/** 拖动或变换结束后读回节点属性，换成元素的相对位置与变换。 */
export function nodeAttrsToElement(
  attrs: Pick<CoverNodeAttrs, 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY'>,
  frame: Frame,
  element?: ElementRoleHint,
  context?: CoverFrameContext,
): Pick<CoverElement, 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY'> {
  const position = frameToElementPoint({ x: attrs.x, y: attrs.y }, frame, element, context);
  return {
    x: position.x,
    y: position.y,
    rotation: attrs.rotation,
    scaleX: attrs.scaleX,
    scaleY: attrs.scaleY,
  };
}

/** 按当前画幅上的像素增量微调元素，折算回 16:9 基准相对坐标。 */
export function nudgeElementPosition(
  element: CoverElement,
  delta: { dx: number; dy: number },
  frame: Frame,
  context?: CoverFrameContext,
): Pick<CoverElement, 'x' | 'y'> {
  const current = elementToFramePoint(element, frame, context);
  return frameToElementPoint(
    { x: current.x + delta.dx, y: current.y + delta.dy },
    frame,
    element,
    context,
  );
}
