/** 封面画面尺寸与导出规格。 */
import type { CoverAspectRatio, CoverPlatformId } from './types';

/** 底图基准尺寸：16:9 横版。 */
export const COVER_SIZE = { width: 1920, height: 1080 };

/** 各画幅对应的标准渲染像素尺寸。 */
export const COVER_ASPECT_FRAMES: Record<
  CoverAspectRatio,
  { label: string; fileLabel: string; width: number; height: number }
> = {
  '16:9': { label: '16:9 横版', fileLabel: '16x9', width: 1920, height: 1080 },
  '4:3': { label: '4:3 横版', fileLabel: '4x3', width: 1440, height: 1080 },
  '3:4': { label: '3:4 竖版', fileLabel: '3x4', width: 1080, height: 1440 },
  '9:16': { label: '9:16 竖屏', fileLabel: '9x16', width: 1080, height: 1920 },
};

export const COVER_EXPORTS: Record<
  'youtube' | 'bilibili' | 'wechatPortrait',
  { label: string; fileLabel: string; width: number; height: number }
> = {
  // 16:9：YouTube 缩略图，也用作 B 站播放页封面。
  youtube: { label: '16:9（YouTube / B 站）', fileLabel: '16x9', width: 1920, height: 1080 },
  // 4:3：B 站稿件列表页封面。B 站要求 16:9 与 4:3 两张分别上传（2026-11-10 查询：
  // B 站专栏 opus/517638323328040669 与投稿接口 cover / cover43 字段；以创作中心上传页提示为准）。
  bilibili: { label: 'B 站 4:3', fileLabel: 'bilibili-4x3', width: 1440, height: 1080 },
  // 3:4：视频号竖版封面（个人主页与推荐流展示）。
  wechatPortrait: { label: '视频号 3:4', fileLabel: 'wechat-3x4', width: 1080, height: 1440 },
};

function sanitizeTitle(videoTitle: string) {
  return (
    videoTitle
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || '封面'
  );
}

/** 导出的默认文件名：去掉 Windows 文件名里不允许的字符，平台部分用不含冒号的标签。 */
export function coverFileName(videoTitle: string, platform: keyof typeof COVER_EXPORTS) {
  return `${sanitizeTitle(videoTitle)}-封面-${COVER_EXPORTS[platform].fileLabel}`;
}

/** 按发布平台与画幅生成导出文件名。 */
export function coverPlatformFileName(
  videoTitle: string,
  platform: CoverPlatformId,
  aspectRatio: CoverAspectRatio,
) {
  return `${sanitizeTitle(videoTitle)}-封面-${platform}-${COVER_ASPECT_FRAMES[aspectRatio].fileLabel}`;
}
