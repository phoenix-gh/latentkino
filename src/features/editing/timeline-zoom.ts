// 时间轴缩放（每秒多少像素）按视频记在本机：下次打开同一个视频的剪辑页时沿用上次的比例。
// 这是界面偏好，不写进剪辑工程；浏览器存储不可用或值无效时回到默认比例。

export const MIN_ZOOM = 20;
export const MAX_ZOOM = 200;
export const DEFAULT_ZOOM = 80;

function zoomKey(videoId: string) {
  return `editing.timelineZoom.${videoId}`;
}

export function clampZoom(zoom: number) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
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
