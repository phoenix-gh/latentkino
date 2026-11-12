/**
 * 元素与 Konva 节点属性互换：节点以元素中心为原点（offset 为宽高一半），旋转缩放都绕中心；
 * 斜切存角度，Konva 用切变系数（tan）。预览和导出用同一份换算。
 */
import type { CoverElement } from '../../shared/cover';

type Frame = { width: number; height: number };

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

function shear(degrees: number) {
  return degrees ? Math.tan((degrees * Math.PI) / 180) : 0;
}

export function elementNodeAttrs(
  size: { width: number; height: number },
  element: CoverElement,
  frame: Frame,
): CoverNodeAttrs {
  return {
    x: element.x * frame.width,
    y: element.y * frame.height,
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
): Pick<CoverElement, 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY'> {
  return {
    x: attrs.x / frame.width,
    y: attrs.y / frame.height,
    rotation: attrs.rotation,
    scaleX: attrs.scaleX,
    scaleY: attrs.scaleY,
  };
}
