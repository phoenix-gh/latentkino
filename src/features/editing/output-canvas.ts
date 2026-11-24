import type { VideoSpec } from '../../shared/domain';
import {
  COMMON_VIDEO_ASPECT_RATIOS,
  videoSpecWithAspectRatio,
} from '../../shared/video-aspect-ratio';

export const CANVAS_RATIOS = [
  'source',
  ...COMMON_VIDEO_ASPECT_RATIOS,
  '4:5',
  '4:3',
  '3:4',
] as const;
export const MIN_CANVAS_SCALE = 0.1;
export const MAX_CANVAS_SCALE = 4;

export interface OutputCanvas {
  ratio: (typeof CANVAS_RATIOS)[number];
  scale: number;
  // 剩余空间的对齐比例。放大超出画布时，0 和 1 分别选取开头和末尾的画面。
  x: number;
  y: number;
}

export const DEFAULT_CANVAS: OutputCanvas = { ratio: 'source', scale: 1, x: 0.5, y: 0.5 };

export function defaultPlacement(canvas: OutputCanvas) {
  return (
    canvas.scale === DEFAULT_CANVAS.scale &&
    canvas.x === DEFAULT_CANVAS.x &&
    canvas.y === DEFAULT_CANVAS.y
  );
}

export function storedCanvas(canvas: OutputCanvas | undefined) {
  return canvas?.ratio === 'source' && defaultPlacement(canvas) ? undefined : canvas;
}

type Size = { width: number; height: number };
type CanvasDocument = { spec: VideoSpec; canvas?: OutputCanvas };

const evenSize = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** 制作规格允许奇数尺寸；适配画布时，将合成中间帧与编码尺寸对齐至偶数。 */
export function evenFrame(size: Size) {
  return { width: evenSize(size.width), height: evenSize(size.height) };
}

export function outputFrame({ spec, canvas }: CanvasDocument) {
  if (!canvas || !storedCanvas(canvas)) return spec;
  const frame = canvas.ratio === 'source' ? spec : videoSpecWithAspectRatio(spec, canvas.ratio);
  return { ...frame, ...evenFrame(frame) };
}

/** 先将制作画面等比放入输出画布，再按可移动距离对齐。使用偶数像素让预览和 YUV420 导出共用边界。 */
export function videoRect(source: Size, frame: Size, canvas = DEFAULT_CANVAS) {
  if (canvas.scale === 1 && source.width === frame.width && source.height === frame.height)
    return { width: frame.width, height: frame.height, left: 0, top: 0 };
  const factor = Math.min(frame.width / source.width, frame.height / source.height) * canvas.scale;
  const width = evenSize(source.width * factor);
  const height = evenSize(source.height * factor);
  const left = Math.round(((frame.width - width) * canvas.x) / 2) * 2;
  const top = Math.round(((frame.height - height) * canvas.y) / 2) * 2;
  return { width, height, left, top };
}

/** 合成所有视频轨后、叠字幕和图文前调用。先裁出可见区域，避免大幅放大时创建超大中间帧。 */
export function outputCanvasFilter(doc: CanvasDocument) {
  if (!doc.canvas) return '';
  const frame = outputFrame(doc);
  const rect = videoRect(doc.spec, frame, doc.canvas);
  const visibleWidth = Math.min(frame.width, rect.width);
  const visibleHeight = Math.min(frame.height, rect.height);
  const filters: string[] = [];
  if (rect.width > frame.width || rect.height > frame.height) {
    const source = evenFrame(doc.spec);
    const horizontal = sourceCrop(source.width, rect.width, visibleWidth, rect.left);
    const vertical = sourceCrop(source.height, rect.height, visibleHeight, rect.top);
    filters.push(`crop=${horizontal.size}:${vertical.size}:${horizontal.start}:${vertical.start}`);
  }
  filters.push(`scale=${visibleWidth}:${visibleHeight}`, 'setsar=1');
  if (visibleWidth < frame.width || visibleHeight < frame.height)
    filters.push(
      `pad=${frame.width}:${frame.height}:${Math.max(0, rect.left)}:${Math.max(0, rect.top)}:black`,
    );
  return filters.join(',');
}

function sourceCrop(sourceSize: number, scaledSize: number, visibleSize: number, offset: number) {
  const factor = sourceSize / scaledSize;
  const size = evenSize(visibleSize * factor);
  const start = Math.round((-offset * factor) / 2) * 2;
  return { size, start: Math.max(0, Math.min(sourceSize - size, start)) };
}
