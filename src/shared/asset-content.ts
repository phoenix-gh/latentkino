import type { Asset } from './domain';
type AssetContent = { type?: string; brief?: string; description?: string };

/** 角色统一使用 brief；旧 description 仅作为导入兼容入口。空 brief 也是有效值。 */
export function assetSummary(asset: AssetContent): string {
  return asset.type === 'character'
    ? (asset.brief ?? asset.description ?? '')
    : (asset.description ?? asset.brief ?? '');
}

/**
 * 生成视频时引用清单里素材附带的文字。角色的外貌由参考图给出，只带角色特点（性格、声音等），
 * 没填就不带文字；场景和道具仍带简述。
 */
export function videoReferenceText(asset: AssetContent & { traits?: string }) {
  if (asset.type === 'character') return asset.traits ? { traits: asset.traits } : {};
  return assetSummaryFields(asset.type, assetSummary(asset));
}

export function assetSummaryFields(type: string | undefined, summary: string) {
  return type === 'character'
    ? { brief: summary, description: undefined }
    : { description: summary, brief: undefined };
}

export function normalizeAssetContent<T extends AssetContent>(asset: T): T {
  const summary = assetSummary(asset);
  const { description: _description, brief: _brief, ...rest } = asset;
  return (
    asset.type === 'character' ? { ...rest, brief: summary } : { ...rest, description: summary }
  ) as T;
}

/** 类型切换保留当前内容，并同步切换字段名。 */
export function changeAssetType<T extends AssetContent>(asset: T, type: T['type']): T {
  return normalizeAssetContent({
    ...asset,
    type,
    ...(asset.type !== type ? { templateSelections: undefined } : {}),
    ...assetSummaryFields(type, assetSummary(asset)),
  });
}

export function normalizeStoredAssetContent<T>(kind: string, input: T): T {
  if (!input || typeof input !== 'object') return input;
  if (kind === 'asset') return normalizeAssetContent(input as AssetContent) as T;
  if (kind === 'stage') {
    const stage = input as { stage?: string; content?: unknown };
    if (stage.stage === 'assets' && Array.isArray(stage.content)) {
      return {
        ...input,
        content: stage.content.map((row) =>
          // 选用共享素材的条目只记录引用，不补 brief 或 description。
          row &&
          typeof row === 'object' &&
          !row.sharedAssetId &&
          ['character', 'scene', 'prop'].includes(row.type)
            ? normalizeAssetContent(row)
            : row,
        ),
      };
    }
  }
  return input;
}

/**
 * 设计素材：角色、场景、道具，以图片为载体，参与出图、模板、构图、剧本提取与引用清单。
 * 镜头画面（frame）和音色（voice）不是设计素材，判断“是不是角色/场景/道具”统一用这里。
 */
export const DESIGN_ASSET_TYPES = ['character', 'scene', 'prop'] as const;
export const LIBRARY_IMAGE_TYPES = [...DESIGN_ASSET_TYPES, 'other'] as const;
export const LIBRARY_ASSET_TYPES = [...LIBRARY_IMAGE_TYPES, 'voice'] as const;

export type LibraryImageType = (typeof LIBRARY_IMAGE_TYPES)[number];

export function isLibraryImageType(type: string): type is LibraryImageType {
  return (LIBRARY_IMAGE_TYPES as readonly string[]).includes(type);
}

export type DesignAssetType = (typeof DESIGN_ASSET_TYPES)[number];

export function isDesignAssetType(type: string): type is DesignAssetType {
  return (DESIGN_ASSET_TYPES as readonly string[]).includes(type);
}

export function isDesignAsset<T extends { type: string }>(
  asset: T,
): asset is T & { type: DesignAssetType } {
  return isDesignAssetType(asset.type);
}

/** 音色素材的版本文件是参考音频，不进入任何出图流程。 */
export function isVoiceAsset(asset: { type: string }): boolean {
  return asset.type === 'voice';
}

/** 素材库管理可复用的图片和音色；镜头画面由分镜流程管理。 */
export function isLibraryAsset(asset: { type: string }): boolean {
  return isLibraryImageType(asset.type) || isVoiceAsset(asset);
}

/** 各类素材的中文名称，用于徽标和标题；图片参考用途选择另有清单，不包含音色。 */
export const ASSET_TYPE_LABELS: Record<Asset['type'], string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  other: '其他',
  frame: '镜头画面',
  voice: '音色',
};
