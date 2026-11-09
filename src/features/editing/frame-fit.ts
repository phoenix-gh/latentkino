// 素材画面怎样放进成片画幅：预览（object-fit）和导出（ffmpeg 缩放滤镜）共用这一条规则。
// 生成模型输出的分辨率常与成片比例只差一点（如 1376×768 放进 1920×1080），等比缩小会在上下或左右
// 留出几像素的细黑边；差距很小时改为铺满并裁掉边缘的少量画面。比例差得多（横屏素材放进竖屏）
// 仍整幅显示、黑底补边，避免裁掉大块内容。

/** 素材与成片宽高比的相对差在这个范围内时铺满裁边（3% 约等于 1080 高度上裁掉 16 像素）。 */
export const COVER_TOLERANCE = 0.03;

export type FrameFit = 'cover' | 'contain';

export function frameFit(
  source: { width: number; height: number } | undefined,
  frame: { width: number; height: number },
): FrameFit {
  if (!source?.width || !source.height) return 'contain';
  const sourceRatio = source.width / source.height;
  const frameRatio = frame.width / frame.height;
  return Math.abs(sourceRatio / frameRatio - 1) <= COVER_TOLERANCE ? 'cover' : 'contain';
}

/** 导出用的缩放滤镜：输出正好是成片宽高，铺满时居中裁边，整幅时居中补黑边。 */
export function frameFitFilter(fit: FrameFit, width: number, height: number) {
  return fit === 'cover'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
}
