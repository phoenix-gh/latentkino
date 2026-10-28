import type { Asset, Entity, VideoSpec } from '../../shared/domain';
import type { ShotMode } from './shot-mode';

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
