import type { ModelConfig } from '../../shared/domain';
import { imageModelSizes, resolveApiImageSize } from '../../shared/image-generation';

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

/** 档位表达期望画幅；API 先匹配比例，再选最接近期望像素数的已配置尺寸。 */
export function imageToolApiSize(
  model: ModelConfig,
  spec: { width: number; height: number },
): string {
  const sizes = imageModelSizes(model).filter((size) => size !== 'auto');
  const requestedRatio = spec.width / spec.height;
  const requestedArea = spec.width * spec.height;
  sizes.sort((left, right) => {
    const [leftWidth, leftHeight] = left.split('x').map(Number);
    const [rightWidth, rightHeight] = right.split('x').map(Number);
    const ratioDifference =
      Math.abs(Math.log(leftWidth / leftHeight / requestedRatio)) -
      Math.abs(Math.log(rightWidth / rightHeight / requestedRatio));
    if (Math.abs(ratioDifference) > 1e-6) return ratioDifference;
    return (
      Math.abs(Math.log((leftWidth * leftHeight) / requestedArea)) -
      Math.abs(Math.log((rightWidth * rightHeight) / requestedArea))
    );
  });
  return resolveApiImageSize(model, spec, sizes[0] ?? 'auto');
}
