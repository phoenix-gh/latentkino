/**
 * 导出与采用：离屏建一个导出尺寸的 Konva 画布，用与预览相同的元素与绘制规则画出 PNG。
 * 先等字体、底图和全部图片加载完；任一失败就抛错，不带着替代字体或缺图导出。
 */
import Konva from 'konva';
import {
  coverFrameScale,
  resolveCoverElements,
  type CoverTemplate,
  type VideoCover,
} from '../../shared/cover';
import { ensureCoverFonts } from './cover-fonts';
import { loadCoverImage } from './cover-images';
import {
  backgroundRect,
  createCanvasMeasure,
  paintCoverElement,
  prepareCoverElements,
} from './paint';

/** template、cover 为迁移后的数据。 */
export async function renderCoverPng(input: {
  template: CoverTemplate;
  cover: VideoCover;
  backgroundFileId?: string;
  size: { width: number; height: number };
}): Promise<string> {
  const frame = input.size;
  const resolved = resolveCoverElements(input.template, input.cover);
  await ensureCoverFonts(resolved.map((item) => item.element));
  const background = input.backgroundFileId
    ? await loadCoverImage(input.backgroundFileId).catch(() => {
        throw new Error('封面底图加载失败。');
      })
    : undefined;
  const images = new Map<string, HTMLImageElement>();
  for (const { element } of resolved) {
    if (element.kind !== 'image' || images.has(element.fileId)) continue;
    images.set(
      element.fileId,
      await loadCoverImage(element.fileId).catch(() => {
        throw new Error(`图片“${element.name}”加载失败。`);
      }),
    );
  }
  const prepared = prepareCoverElements({
    template: input.template,
    cover: input.cover,
    frame,
    measure: createCanvasMeasure(),
    images,
  });
  const stage = new Konva.Stage({
    container: document.createElement('div'),
    width: frame.width,
    height: frame.height,
  });
  try {
    const layer = new Konva.Layer();
    stage.add(layer);
    if (background) {
      layer.add(new Konva.Image({ image: background, ...backgroundRect(background, frame) }));
    } else {
      layer.add(
        new Konva.Rect({
          width: frame.width,
          height: frame.height,
          fillLinearGradientStartPoint: { x: 0, y: 0 },
          fillLinearGradientEndPoint: { x: frame.width, y: frame.height },
          fillLinearGradientColorStops: [0, '#1f2a44', 1, '#3b1f4a'],
        }),
      );
    }
    const frameScale = coverFrameScale(frame);
    for (const item of prepared) {
      layer.add(
        new Konva.Shape({
          ...item.attrs,
          sceneFunc: (context) => paintCoverElement(context._context, item, frameScale),
        }),
      );
    }
    layer.draw();
    return stage.toDataURL({ mimeType: 'image/png', pixelRatio: 1 });
  } finally {
    stage.destroy();
  }
}
