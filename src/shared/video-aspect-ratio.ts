import type { VideoSpec } from './domain';

export const COMMON_VIDEO_ASPECT_RATIOS = ['16:9', '9:16', '1:1'] as const;

/** 切换比例时保留原视频的长边，并保持尺寸为偶数以便视频编码。 */
export function videoSpecWithAspectRatio(spec: VideoSpec, aspectRatio: string): VideoSpec {
  const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
  const longEdge = Math.max(spec.width, spec.height);
  const width =
    ratioWidth >= ratioHeight
      ? longEdge
      : Math.round((longEdge * ratioWidth) / ratioHeight / 2) * 2;
  const height =
    ratioWidth >= ratioHeight
      ? Math.round((longEdge * ratioHeight) / ratioWidth / 2) * 2
      : longEdge;
  return { ...spec, aspectRatio, width, height };
}
