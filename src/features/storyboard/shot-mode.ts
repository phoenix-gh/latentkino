/**
 * 分镜镜头的视频生成方式。
 *
 * 分镜阶段只在三种方式间选择：文生视频、以采用的分镜图为首帧、按参考素材生成。
 * 未手动指定时按素材自动判断，规划视频段落和界面展示共用同一套规则。
 */
import type { Mode } from '../../shared/domain';

export const SHOT_MODES = ['T2VA', 'I2VA', 'Reference'] as const;
export type ShotMode = (typeof SHOT_MODES)[number];

export const SHOT_MODE_LABELS: Record<ShotMode, string> = {
  T2VA: '文生视频',
  I2VA: '首帧生视频',
  Reference: '参考生视频',
};

type ShotModeSource = {
  generationMode?: ShotMode;
  adoptedVersionId?: string;
  adoptedImageKind?: 'frame' | 'grid';
  referenceVersionIds: string[];
};

/** 采用的分镜图是宫格故事板：只能随参考素材一起提交，不能作为首帧。 */
export function adoptsGrid(shot: ShotModeSource): boolean {
  return !!shot.adoptedVersionId && shot.adoptedImageKind === 'grid';
}

/**
 * 采用宫格时按参考生成（不支持时由 shotModeIssue 提示）；采用起始帧时作为首帧；
 * 否则有参考素材且工作流支持时按参考生成；都没有则文生。
 */
export function autoShotMode(shot: ShotModeSource, supportsReference: boolean): ShotMode {
  if (adoptsGrid(shot)) return 'Reference';
  if (shot.adoptedVersionId) return 'I2VA';
  if (shot.referenceVersionIds.length && supportsReference) return 'Reference';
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
    if (mode === 'Reference' && !supportsReference) return '宫格故事板需要支持参考生视频的模型。';
    return;
  }
  if (mode === 'I2VA' && !shot.adoptedVersionId) return '首帧生视频需要先采用一张分镜图。';
  if (mode === 'Reference' && !shot.referenceVersionIds.length)
    return '参考生视频需要至少一个参考素材。';
}

/** 旧数据中的工作流可能没有 modes 字段，视为不支持参考生成。 */
export function workflowSupportsReference(workflow?: { modes?: Mode[] }) {
  return !!workflow?.modes?.includes('Reference');
}
