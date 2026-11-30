/**
 * 平台封面的共用规则：发布视频工作台和外部 agent（MCP）都按这里
 * 读取平台方案、查找封面图片与采用结果、把 AI 设计结果套用到平台方案，保证两边行为一致。
 * 这里只有纯函数，读写数据库由调用方负责。
 */
import type { Workspace } from '../../shared/domain';
import {
  applyCoverAiDesign,
  COVER_PLATFORMS,
  resolvePlatformPlan,
  type CoverAiDesign,
  type CoverPlatformId,
  type CoverPlatformPlan,
  type CoverTemplate,
  type VideoCover,
} from '../../shared/cover';
import {
  linkAssetMentionsInPrompt,
  resolveCharacterVersionIds,
  resolveCoverReferences,
} from './cover-references';

/** 单个平台最多挂载的项目素材参考图数量。 */
export const MAX_COVER_ASSET_REFERENCES = 12;

/**
 * 当前可编辑的平台方案：旧数据里的画幅不在平台允许范围内时，换成平台默认画幅，
 * 避免按平台不支持的尺寸出图。
 */
export function editablePlatformPlan(
  cover: VideoCover,
  platform: CoverPlatformId,
): CoverPlatformPlan {
  const spec = COVER_PLATFORMS[platform];
  const resolved = resolvePlatformPlan(cover, platform).plan;
  const aspectRatio = spec.aspectRatios.includes(resolved.aspectRatio)
    ? resolved.aspectRatio
    : spec.defaultAspectRatio;
  return resolved.aspectRatio === aspectRatio ? resolved : { ...resolved, aspectRatio };
}

/** 承载本平台封面图片版本的 frame 素材；YouTube 和视频号兼容旧版顶层字段。 */
export function platformCoverAssetId(
  cover: VideoCover,
  plan: CoverPlatformPlan,
  platform: CoverPlatformId,
): string | undefined {
  if (plan.assetId) return plan.assetId;
  if (platform === 'youtube') return cover.assetId;
  if (platform === 'wechat') return cover.portraitAssetId;
  return undefined;
}

/** 读取指定平台已采用的封面文件：避免把其他平台写入顶层的 adoptedFileId 误算成 YouTube 已采用。 */
export function platformAdoptedFileId(
  cover: VideoCover,
  platform: CoverPlatformId,
): string | undefined {
  const stored = cover.platforms?.[platform]?.adoptedFileId;
  if (stored) return stored;
  if (platform !== 'youtube' || !cover.adoptedFileId) return undefined;
  const ownedByOtherPlatform = Object.entries(cover.platforms ?? {}).some(
    ([key, plan]) => key !== 'youtube' && plan?.adoptedFileId === cover.adoptedFileId,
  );
  return ownedByOtherPlatform ? undefined : cover.adoptedFileId;
}

/** 平台方案当前挂载的素材版本；尚未手动维护时按角色名回退匹配。 */
export function planAssetVersionIds(workspace: Workspace, plan: CoverPlatformPlan): string[] {
  return plan.referenceAssetVersionIds !== undefined
    ? [...plan.referenceAssetVersionIds]
    : resolveCharacterVersionIds(workspace, plan.characterNames);
}

/**
 * 把模型返回的平台设计套用到平台方案：
 * - 重新生成画面时，按设计里的角色名挂载本集角色参考图，保留用户手动加的非角色素材；
 * - 提示词里出现的素材名自动转成 @ 引用，生图时按提交顺序解析成第几张参考图；
 * - 只重写文案（scope 为 publish）时不动参考图和提示词。
 */
export function planWithAiDesign(input: {
  workspace: Workspace;
  template: CoverTemplate;
  plan: CoverPlatformPlan;
  design: CoverAiDesign;
  scope: 'all' | 'layout' | 'publish';
  presetId: string;
}): CoverPlatformPlan {
  const { workspace, template, plan, design, scope, presetId } = input;
  const designedPlan = applyCoverAiDesign({ template, plan, design, scope });
  if (scope === 'publish') return { ...designedPlan, presetId };
  const characterVersionIds = resolveCharacterVersionIds(workspace, designedPlan.characterNames);
  const nonCharacterVersionIds = planAssetVersionIds(workspace, plan).filter((versionId) => {
    const version = workspace.assetVersions.find((item) => item.id === versionId);
    const asset = version
      ? workspace.assets.find((item) => item.id === version.assetId)
      : undefined;
    return asset && asset.type !== 'character';
  });
  const referenceAssetVersionIds = [
    ...new Set([...characterVersionIds, ...nonCharacterVersionIds]),
  ].slice(0, MAX_COVER_ASSET_REFERENCES);
  const planWithReferences: CoverPlatformPlan = {
    ...designedPlan,
    presetId,
    referenceAssetVersionIds,
  };
  const assetReferences = resolveCoverReferences(workspace, template, planWithReferences).filter(
    (item) => item.kind === 'asset',
  );
  const imagePrompt = linkAssetMentionsInPrompt(
    planWithReferences.imagePrompt ?? planWithReferences.scene ?? '',
    assetReferences,
  );
  return { ...planWithReferences, imagePrompt };
}
