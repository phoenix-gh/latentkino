/**
 * 封面元素绘制：预览（react-konva）和导出（离屏 Konva.Stage）共用。
 *
 * - prepareCoverElements 把元素算成“尺寸 + 节点属性 + 排版”，两边按同一结果建节点。
 * - paintCoverElement 在节点自身坐标 [0,width]×[0,height] 内画内容，旋转缩放斜切由 Konva 处理。
 */
import {
  coverFrameScale,
  layoutCoverText,
  resolveCoverElements,
  type CoverElement,
  type CoverMeasure,
  type CoverTemplate,
  type CoverTextLayout,
  type VideoCover,
} from '../../shared/cover';
import { coverFont } from './cover-fonts';
import {
  collectTitleGroupIds,
  elementNodeAttrs,
  type CoverFrameContext,
  type CoverNodeAttrs,
} from './node-attrs';

type Frame = { width: number; height: number };

export interface PreparedCoverElement {
  element: CoverElement;
  scope: 'series' | 'episode';
  overridden: boolean;
  attrs: CoverNodeAttrs;
  layout?: CoverTextLayout;
  image?: HTMLImageElement;
}

/** 用离屏 canvas 测量文字宽度，字体串与绘制时一致。 */
export function createCanvasMeasure(): CoverMeasure {
  const context = document.createElement('canvas').getContext('2d')!;
  return (text, fontSize, style) => {
    context.font = coverFont(style, fontSize);
    return context.measureText(text).width;
  };
}

/** 要画的元素（系列在下、本集在上），带尺寸、节点属性和排版。 */
export function prepareCoverElements(input: {
  template: CoverTemplate;
  cover: VideoCover;
  frame: Frame;
  measure: CoverMeasure;
  images: Map<string, HTMLImageElement>;
}): PreparedCoverElement[] {
  const { frame, measure, images } = input;
  const scale = coverFrameScale(frame);
  const frameContext: CoverFrameContext = {
    layout: input.cover.layout,
    titleGroupIds: collectTitleGroupIds(input.template, input.cover),
  };
  return resolveCoverElements(input.template, input.cover).map(({ element, scope, overridden }) => {
    if (element.kind === 'image') {
      const image = images.get(element.fileId);
      const width = element.width * 1080 * scale;
      const height = image ? width * (image.naturalHeight / image.naturalWidth) : width;
      return {
        element,
        scope,
        overridden,
        image,
        attrs: elementNodeAttrs({ width, height }, element, frame, frameContext),
      };
    }
    const layout = layoutCoverText({ element, headline: input.cover.headline, frame, measure });
    return {
      element,
      scope,
      overridden,
      layout,
      attrs: elementNodeAttrs(
        { width: Math.max(layout.width, 1), height: Math.max(layout.height, 1) },
        element,
        frame,
        frameContext,
      ),
    };
  });
}

function paintText(
  context: CanvasRenderingContext2D,
  prepared: PreparedCoverElement & { element: Extract<CoverElement, { kind: 'text' }> },
  frameScale: number,
) {
  const { element, layout, attrs } = prepared;
  if (!layout || !layout.rows.length) return;
  const { style } = element;
  const fontSize = layout.fontSize;
  if (element.background) {
    // 底块带一点阴影，与旧版等级角标一致。
    context.save();
    context.shadowColor = 'rgba(0, 0, 0, 0.35)';
    context.shadowBlur = attrs.height * 0.08;
    context.fillStyle = element.background.fill;
    context.beginPath();
    context.roundRect(0, 0, attrs.width, attrs.height, element.background.radius * frameScale);
    context.fill();
    context.restore();
  }
  context.font = coverFont(style, fontSize);
  context.textBaseline = 'top';
  context.lineJoin = 'round';
  const spaceWidth = context.measureText(' ').width;
  const lineHeight = fontSize * style.lineHeight;
  const textHeight = layout.rows.length * lineHeight;
  const top = (attrs.height - textHeight) / 2;
  layout.rows.forEach((row, rowIndex) => {
    const rowWidth = context.measureText(row.map((run) => run.text).join(' ')).width;
    const edge = layout.padding + layout.inset;
    let x =
      style.align === 'left'
        ? edge
        : style.align === 'right'
          ? attrs.width - edge - rowWidth
          : (attrs.width - rowWidth) / 2;
    const y = top + rowIndex * lineHeight + fontSize * 0.05;
    for (const run of row) {
      context.save();
      if (style.shadow) {
        context.shadowColor = 'rgba(0, 0, 0, 0.45)';
        context.shadowBlur = fontSize * 0.08;
        context.shadowOffsetY = fontSize * 0.05;
      }
      if (style.strokeWidth > 0) {
        // 描边画在字形两侧，宽度取两倍才是字外实际看到的描边粗细。
        context.lineWidth = fontSize * style.strokeWidth * 2;
        context.strokeStyle = style.stroke;
        context.strokeText(run.text, x, y);
        context.shadowColor = 'transparent';
      }
      context.fillStyle = run.color;
      context.fillText(run.text, x, y);
      context.restore();
      x += context.measureText(run.text).width + spaceWidth;
    }
  });
}

/** 在节点坐标内画元素内容；图片未加载时画浅色占位框。 */
export function paintCoverElement(
  context: CanvasRenderingContext2D,
  prepared: PreparedCoverElement,
  frameScale: number,
) {
  const { element, attrs } = prepared;
  if (element.kind === 'text') {
    paintText(context, prepared as Parameters<typeof paintText>[1], frameScale);
    return;
  }
  context.save();
  if (prepared.image) {
    context.globalAlpha = element.opacity;
    context.drawImage(prepared.image, 0, 0, attrs.width, attrs.height);
  } else {
    context.fillStyle = 'rgba(203, 213, 225, 0.5)';
    context.fillRect(0, 0, attrs.width, attrs.height);
    context.setLineDash([8, 6]);
    context.strokeStyle = 'rgba(100, 116, 139, 0.9)';
    context.strokeRect(0, 0, attrs.width, attrs.height);
  }
  context.restore();
}

/** 底图铺满画面并居中裁切；模型返回的尺寸可能与请求的 1920×1080 略有出入。 */
export function backgroundRect(image: HTMLImageElement, frame: Frame) {
  const scale = Math.max(frame.width / image.naturalWidth, frame.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}
