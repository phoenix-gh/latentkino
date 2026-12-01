// 时间轴缩放（每秒多少像素）按视频记在本机：下次打开同一个视频的剪辑页时沿用上次的比例。
// 这是界面偏好，不写进剪辑工程；浏览器存储不可用或值无效时回到默认比例。

export const MIN_ZOOM = 10;
export const MAX_ZOOM = 150;
export const DEFAULT_ZOOM = 80;
export const ZOOM_STEP = 5;

function zoomKey(videoId: string) {
  return `editing.timelineZoom.${videoId}`;
}

export function clampZoom(zoom: number) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/** 按滚轮方向缩放时间轴：向上（deltaY < 0）放大，向下（deltaY > 0）缩小，步长对齐滑块刻度。 */
export function zoomByWheel(currentZoom: number, deltaY: number) {
  if (!Number.isFinite(deltaY) || deltaY === 0) return clampZoom(currentZoom);
  const step = Math.max(ZOOM_STEP, Math.round((currentZoom * 0.15) / ZOOM_STEP) * ZOOM_STEP);
  const next = deltaY < 0 ? currentZoom + step : currentZoom - step;
  return clampZoom(next);
}

/** 缩放后保持鼠标指向的时间点停在原屏幕位置，避免时间轴突然漂移。 */
export function scrollLeftForZoomAnchor(input: {
  currentZoom: number;
  nextZoom: number;
  scrollLeft: number;
  pointerX: number;
  startLeft: number;
}) {
  const clampedPointerX = Math.max(0, input.pointerX);
  const contentX = input.scrollLeft + clampedPointerX - input.startLeft;
  if (contentX <= 0 || input.currentZoom <= 0) return 0;
  const anchorSeconds = contentX / input.currentZoom;
  return Math.max(
    0,
    Math.round(input.startLeft + anchorSeconds * input.nextZoom - clampedPointerX),
  );
}

export function readTimelineZoom(videoId: string) {
  try {
    const saved = Number(localStorage.getItem(zoomKey(videoId)));
    return saved > 0 ? clampZoom(saved) : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function writeTimelineZoom(videoId: string, zoom: number) {
  try {
    localStorage.setItem(zoomKey(videoId), String(zoom));
  } catch {
    // 偏好写入失败不影响剪辑。
  }
}
