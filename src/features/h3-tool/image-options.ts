export const IMAGE_TOOL_RATIOS = [
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '21:9',
] as const;
export const IMAGE_TOOL_RESOLUTIONS = ['1K', '2K', '4K'] as const;
export type ImageToolResolution = (typeof IMAGE_TOOL_RESOLUTIONS)[number];

/** 档位按长边计算，短边对齐到 16 像素以兼容图片工作流。 */
export function imageToolSpec(aspectRatio: string, resolution: ImageToolResolution) {
  const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
  const longEdge = { '1K': 1024, '2K': 2048, '4K': 4096 }[resolution];
  const scale = longEdge / Math.max(ratioWidth, ratioHeight);
  return {
    width: Math.round((ratioWidth * scale) / 16) * 16,
    height: Math.round((ratioHeight * scale) / 16) * 16,
    aspectRatio,
  };
}
