import type { Asset, Entity, VideoSpec } from '../../shared/domain';
import type { ShotMode } from './shot-mode';

export type BoardImageKind = 'frame' | 'grid';

export interface BoardShot extends Entity {
  videoId: string;
  order: number;
  title: string;
  description: string;
  motionIntent: string;
  seconds: number;
  referenceVersionIds: string[];
  /** Requested names from planning, including references not yet available. */
  assetNames?: string[];
  /** Derived names that have no unambiguous selected current-video image. */
  missingAssetNames?: string[];
  imagePrompt: { zh: string; en: string };
  /** 手动指定的视频生成方式；未指定时按分镜图和参考素材自动判断。 */
  generationMode?: ShotMode;
  imageAssetId?: string;
  /** 分镜图类型：起始帧作为视频首帧，宫格故事板随参考素材一起提交；缺省为起始帧。 */
  imageKind?: BoardImageKind;
  /** 宫格故事板的图片提示词，与起始帧的 imagePrompt 分开保存，切换类型不丢草稿。 */
  gridPrompt?: { zh: string; en: string };
  /** 宫格版本单独挂在这个 frame 资产下，版本的类型由所属资产决定。 */
  gridAssetId?: string;
  /** 采用版本的类型，由采用操作写入；缺省为起始帧。 */
  adoptedImageKind?: BoardImageKind;
  adoptedVersionId?: string;
  adoptedSourceSignature?: string;
  /** Derived; never trusted from client saves. */
  imageNeedsReview?: boolean;
  active: boolean;
}

/** Initial implementation exposes scoped assets, without a second asset registry. */
export type VideoAsset = Asset & { videoId?: string };
export interface StoryboardState {
  shots: BoardShot[];
  assets: VideoAsset[];
}
export interface StoryboardSource {
  videoId: string;
  shotId: string;
  signature: string;
  imagePrompt: BoardShot['imagePrompt'];
  referenceVersionIds: string[];
  videoSpec: VideoSpec;
}
