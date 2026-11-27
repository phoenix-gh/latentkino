/** 封面画面尺寸与导出规格。 */
/** 底图尺寸：固定横版，与视频画幅无关。 */
export const COVER_SIZE = { width: 1920, height: 1080 };

export const COVER_EXPORTS: Record<
  'youtube' | 'bilibili' | 'wechatLandscape' | 'wechatPortrait',
  { label: string; fileLabel: string; width: number; height: number }
> = {
  // 16:9：YouTube 缩略图，也用作 B 站播放页封面。
  youtube: { label: '16:9（YouTube / B 站）', fileLabel: '16x9', width: 1920, height: 1080 },
  // 4:3：B 站稿件列表页封面。B 站要求 16:9 与 4:3 两张分别上传（2026-11-10 查询：
  // B 站专栏 opus/517638323328040669 与投稿接口 cover / cover43 字段；以创作中心上传页提示为准）。
  bilibili: { label: 'B 站 4:3', fileLabel: 'bilibili-4x3', width: 1440, height: 1080 },
  // 4:3：微信视频号横版封面（分享卡片与横版展示）。
  wechatLandscape: { label: '视频号 4:3', fileLabel: 'wechat-4x3', width: 1440, height: 1080 },
  // 3:4：微信视频号竖版封面（个人主页与推荐流展示）。
  wechatPortrait: { label: '视频号 3:4', fileLabel: 'wechat-3x4', width: 1080, height: 1440 },
};

/** 导出的默认文件名：去掉 Windows 文件名里不允许的字符，平台部分用不含冒号的标签。 */
export function coverFileName(videoTitle: string, platform: keyof typeof COVER_EXPORTS) {
  const title =
    videoTitle
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || '封面';
  return `${title}-封面-${COVER_EXPORTS[platform].fileLabel}`;
}
