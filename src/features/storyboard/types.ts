import type { Asset, Entity, VideoSpec } from '../../shared/domain';
import type { ShotMode } from './shot-mode';
import type { ReferenceRetention } from '../../shared/reference-retention';

/** 分镜图栏当前编辑的对象：宫格故事板，或某个镜头的关键帧。 */
export type BoardImageTarget = { kind: 'grid' } | { kind: 'keyframe'; beatId: string };

/**
 * 镜头的关键帧：一张 frame 素材，版本挂在素材下，采用一个版本后随视频提交。
 * 签名记录采用时的镜头内容，镜头文字或本段简述改了就需要复核。
 */
export interface ShotKeyframe {
  assetId: string;
  prompt: { zh: string; en: string };
  adoptedVersionId?: string;
  adoptedSignature?: string;
  /** 只有第一个镜头可以设为首帧。 */
  isFirstFrame: boolean;
  /** 派生字段，不落库：已采用版本的签名与当前内容不一致。 */
  needsReview?: boolean;
}

/**
 * 段尾帧在关键帧操作中使用的保留 id：尾帧属于整个分镜段（不属于某个镜头），
 * 但生成、采用、选择、截帧都与镜头关键帧相同，因此用这个 id 复用同一套操作。
 */
export const LAST_FRAME_ID = 'last-frame';

/** 分镜段里的一个镜头：时间首尾相接，文字带 @ 引用，可挂一张关键帧。 */
export interface ShotBeat {
  /** 稳定 id，关键帧和界面列表靠它对应。 */
  id: string;
  start: number;
  end: number;
  /** 镜头文字，声音写在动作里（如“咕噜咕噜地猛喝水”）。 */
  text: string;
  keyframe?: ShotKeyframe;
}

export interface BoardShot extends Entity {
  videoId: string;
  order: number;
  title: string;
  /** 本段故事简述。 */
  description: string;
  shots: ShotBeat[];
  /** 与下一段的衔接说明，只给分镜看，不进入视频提示词。 */
  transition: string;
  /** 整段持续的环境声（如林间鸟鸣、崖顶风声），写进视频提示词的环境声字段。 */
  ambience: string;
  seconds: number;
  referenceVersionIds: string[];
  /** 参考素材的参考方式（H3 保留等级），按版本 id 记录；没有记录的按完整保留。 */
  referenceRetention?: Record<string, ReferenceRetention>;
  /** Requested names from planning, including references not yet available. */
  assetNames?: string[];
  /** Derived names that have no unambiguous selected current-video image. */
  missingAssetNames?: string[];
  /** 手动指定的视频生成方式；未指定时按关键帧和参考素材自动判断。 */
  generationMode?: ShotMode;
  /** 段尾帧（仅自由创作的首尾帧方式提交），界面上显示在最后一个镜头下方。 */
  lastFrame?: ShotKeyframe;
  /** 宫格故事板的图片提示词。 */
  gridPrompt?: { zh: string; en: string };
  /** 宫格故事板的版本挂在这个 frame 素材下。 */
  gridAssetId?: string;
  /** 采用的宫格故事板版本与采用时的来源签名。 */
  adoptedVersionId?: string;
  adoptedSourceSignature?: string;
  /** Derived; never trusted from client saves. 宫格故事板需要复核。 */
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
  /** 关键帧任务所属的镜头；宫格任务没有。 */
  beatId?: string;
  signature: string;
  prompt: { zh: string; en: string };
  referenceVersionIds: string[];
  videoSpec: VideoSpec;
}
