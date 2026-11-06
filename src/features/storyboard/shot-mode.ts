/**
 * 分镜镜头的视频生成方式。
 *
 * 故事创作在三种方式间选择：文生视频、以 Shot 1 的关键帧为首帧、按参考素材和关键帧生成；
 * 自由创作另有首尾帧（Shot 1 首帧 + 段尾帧），只能手动指定。
 * 未手动指定时按素材自动判断，规划视频段落和界面展示共用同一套规则。
 */
import type { Mode } from '../../shared/domain';
import type { ProductionMode } from '../../shared/production-flows';

export const SHOT_MODES = ['T2VA', 'I2VA', 'FL2VA', 'Reference'] as const;
export type ShotMode = (typeof SHOT_MODES)[number];

export const SHOT_MODE_LABELS: Record<ShotMode, string> = {
  T2VA: '文生视频',
  I2VA: '首帧生视频',
  FL2VA: '首尾帧生视频',
  Reference: '参考生视频',
};

const STORY_SHOT_MODES: ShotMode[] = ['T2VA', 'I2VA', 'Reference'];

/** 当前制作方式可选的生成方式：首尾帧只对自由创作开放。 */
export function shotModesFor(productionMode: ProductionMode | undefined): ShotMode[] {
  return productionMode === 'free' ? [...SHOT_MODES] : STORY_SHOT_MODES;
}

export type ShotModeSource = {
  generationMode?: ShotMode;
  /** 采用的宫格故事板版本。 */
  adoptedVersionId?: string;
  referenceVersionIds: string[];
  shots: readonly { keyframe?: { adoptedVersionId?: string; isFirstFrame: boolean } }[];
  lastFrame?: { adoptedVersionId?: string };
};

/** 已采用版本的关键帧；添加了但还没采用的关键帧不提交，也不影响生成方式。 */
export function adoptedKeyframes(shot: ShotModeSource) {
  return shot.shots.flatMap((beat, beatIndex) =>
    beat.keyframe?.adoptedVersionId
      ? [
          {
            beatIndex,
            versionId: beat.keyframe.adoptedVersionId,
            isFirstFrame: beatIndex === 0 && beat.keyframe.isFirstFrame,
          },
        ]
      : [],
  );
}

/** 采用了宫格故事板：只能随参考素材一起提交，不能作为首帧。 */
export function adoptsGrid(shot: ShotModeSource): boolean {
  return !!shot.adoptedVersionId;
}

/** 只有 Shot 1 一张已采用的首帧，没有参考素材和宫格：可以按首帧生视频。 */
function onlyFirstFrame(shot: ShotModeSource): boolean {
  const keyframes = adoptedKeyframes(shot);
  return (
    keyframes.length === 1 &&
    keyframes[0].isFirstFrame &&
    !shot.referenceVersionIds.length &&
    !adoptsGrid(shot)
  );
}

/**
 * 只有首帧时按首帧生视频；有关键帧、参考素材或宫格且工作流支持参考生成时按参考生成；
 * 都没有则文生。采用宫格时总按参考生成（不支持时由 shotModeIssue 提示）。
 */
export function autoShotMode(shot: ShotModeSource, supportsReference: boolean): ShotMode {
  if (adoptsGrid(shot)) return 'Reference';
  if (onlyFirstFrame(shot)) return 'I2VA';
  if ((adoptedKeyframes(shot).length || shot.referenceVersionIds.length) && supportsReference)
    return 'Reference';
  // 工作流不支持参考生成时，Shot 1 已采用的首帧仍可按首帧生视频，其他关键帧和参考素材不提交。
  if (adoptedKeyframes(shot)[0]?.isFirstFrame) return 'I2VA';
  return 'T2VA';
}

export function resolveShotMode(shot: ShotModeSource, supportsReference: boolean): ShotMode {
  return shot.generationMode ?? autoShotMode(shot, supportsReference);
}

/** 手动指定的方式缺少必需素材时返回原因，规划视频段落前必须解决。 */
export function shotModeIssue(
  mode: ShotMode,
  shot: ShotModeSource,
  supportsReference = true,
): string | undefined {
  if (adoptsGrid(shot)) {
    if (mode === 'I2VA') return '宫格故事板不能作为首帧，请改为参考生视频。';
    if (mode === 'FL2VA') return '宫格故事板不能作为首尾帧，请改为参考生视频。';
    if (mode === 'Reference' && !supportsReference) return '宫格故事板需要支持参考生视频的模型。';
    return;
  }
  if (
    mode === 'FL2VA' &&
    (!adoptedKeyframes(shot)[0]?.isFirstFrame || !shot.lastFrame?.adoptedVersionId)
  )
    return '首尾帧生成需要 Shot 1 首帧和尾帧。';
  if (mode === 'I2VA' && !adoptedKeyframes(shot)[0]?.isFirstFrame)
    return '首帧生视频需要在 Shot 1 采用关键帧并设为首帧。';
  if (mode === 'Reference' && !shot.referenceVersionIds.length && !adoptedKeyframes(shot).length)
    return '参考生视频需要至少一个参考素材或关键帧。';
}

/** 旧数据中的工作流可能没有 modes 字段，视为不支持参考生成。 */
export function workflowSupportsReference(workflow?: { modes?: Mode[] }) {
  return !!workflow?.modes?.includes('Reference');
}
