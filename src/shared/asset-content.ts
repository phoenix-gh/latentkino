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
 * 镜头画面（frame）以及音色/BGM/音效等音频素材不是设计素材，判断“是不是角色/场景/道具”统一用这里。
 */
export const DESIGN_ASSET_TYPES = ['character', 'scene', 'prop'] as const;
export const LIBRARY_IMAGE_TYPES = [...DESIGN_ASSET_TYPES, 'other'] as const;
/** 项目共享的独立音频素材类型：用于配乐和音效，不参与角色音色克隆与生图流程。 */
export const AUDIO_MEDIA_ASSET_TYPES = ['bgm', 'sfx'] as const;
/** 素材库中以音频作为版本内容的全部类型（音色、BGM、音效）。 */
export const LIBRARY_AUDIO_TYPES = ['voice', ...AUDIO_MEDIA_ASSET_TYPES] as const;
/** 只允许存入项目共享素材库、不能挂到单集 videoId 的素材类型。 */
export const SHARED_ONLY_ASSET_TYPES = ['other', ...AUDIO_MEDIA_ASSET_TYPES] as const;
export const LIBRARY_ASSET_TYPES = [...LIBRARY_IMAGE_TYPES, ...LIBRARY_AUDIO_TYPES] as const;

export type LibraryImageType = (typeof LIBRARY_IMAGE_TYPES)[number];
export type AudioMediaAssetType = (typeof AUDIO_MEDIA_ASSET_TYPES)[number];
export type LibraryAudioType = (typeof LIBRARY_AUDIO_TYPES)[number];

export function isLibraryImageType(type: string): type is LibraryImageType {
  return (LIBRARY_IMAGE_TYPES as readonly string[]).includes(type);
}

export function isAudioMediaAssetType(type: string): type is AudioMediaAssetType {
  return (AUDIO_MEDIA_ASSET_TYPES as readonly string[]).includes(type);
}

export function isLibraryAudioType(type: string): type is LibraryAudioType {
  return (LIBRARY_AUDIO_TYPES as readonly string[]).includes(type);
}

export function isSharedOnlyAssetType(type: string): boolean {
  return (SHARED_ONLY_ASSET_TYPES as readonly string[]).includes(type);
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

/** 音色素材的版本文件是角色参考音频，不进入任何出图流程，也不与 BGM/音效混用。 */
export function isVoiceAsset(asset: { type: string }): boolean {
  return asset.type === 'voice';
}

/** BGM 与音效素材：项目内共享复用的音频素材，可在剪辑工作台直接拖入配乐或音效轨。 */
export function isAudioMediaAsset<T extends { type: string }>(
  asset: T,
): asset is T & { type: AudioMediaAssetType } {
  return isAudioMediaAssetType(asset.type);
}

/** 全部音频类素材（音色、BGM、音效）：共享波形展示、音频播放与版本管理。 */
export function isAudioAsset<T extends { type: string }>(
  asset: T,
): asset is T & { type: LibraryAudioType } {
  return isLibraryAudioType(asset.type);
}

/** 素材库管理可复用的图片与音频（音色、BGM、音效）；镜头画面由分镜流程管理。 */
export function isLibraryAsset(asset: { type: string }): boolean {
  return isLibraryImageType(asset.type) || isAudioAsset(asset);
}

/** 各类素材的中文名称，用于徽标和标题；图片参考用途选择另有清单，不包含音频素材。 */
export const ASSET_TYPE_LABELS: Record<Asset['type'], string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  other: '其他',
  frame: '镜头画面',
  voice: '音色',
  bgm: 'BGM',
  sfx: '音效',
};
