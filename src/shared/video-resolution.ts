/**
 * 视频分辨率档位：480p、720p 由生成工作流直接出片；1080p 及以上由放大工作流从原始视频放大。
 * 档位写在视频规格里，作为工作流绑定参数“分辨率档位”提交；工作流用“分辨率映射”
 * 把档位换成自己实际接收的值，例如 ResolutionSelector 的 megapixels。
 */
import type { VideoResolution, VideoSpec } from './domain';

export interface VideoResolutionInfo {
  value: VideoResolution;
  label: string;
  /** 16:9 横屏下的参考像素尺寸。 */
  width: number;
  height: number;
  /** 能否直接生成；1080p 及以上需要先有原始视频再放大。 */
  generation: boolean;
}

export const VIDEO_RESOLUTIONS: VideoResolutionInfo[] = [
  { value: '480p', label: '480p', width: 854, height: 480, generation: true },
  { value: '720p', label: '720p', width: 1280, height: 720, generation: true },
  { value: '1080p', label: '1080p', width: 1920, height: 1080, generation: false },
  { value: '2k', label: '2K', width: 2560, height: 1440, generation: false },
  { value: '4k', label: '4K', width: 3840, height: 2160, generation: false },
];

export const VIDEO_RESOLUTION_VALUES = VIDEO_RESOLUTIONS.map((item) => item.value);

/** 旧视频没有档位，按 720p 处理。 */
export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = '720p';

export function videoResolution(spec?: Pick<VideoSpec, 'resolution'>): VideoResolution {
  return spec?.resolution ?? DEFAULT_VIDEO_RESOLUTION;
}

export function videoResolutionLabel(value: string) {
  return VIDEO_RESOLUTIONS.find((item) => item.value === value)?.label ?? value;
}
