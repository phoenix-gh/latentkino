/**
 * 分镜图片的来源签名：采用时记录，内容改动后与当前签名不一致就提示复核。
 * 宫格按整个分镜段计算；关键帧只看本段简述、所属镜头文字、参考素材和画幅。
 */
import { createHash } from 'node:crypto';
import type { Video } from '../../shared/domain';
import type { BoardShot, ShotBeat } from './types';

const EMPTY_PROMPT = { zh: '', en: '' };

/** 签名只取镜头里影响画面的内容；关键帧的提示词草稿和派生状态不算。 */
function beatContent(beat: ShotBeat) {
  return { id: beat.id, start: beat.start, end: beat.end, text: beat.text };
}

/** 宫格故事板的来源签名：标题和顺序不改变画面。 */
export function storyboardSignature(shot: BoardShot, video: Video): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        description: shot.description,
        shots: shot.shots.map(beatContent),
        seconds: shot.seconds,
        gridPrompt: shot.gridPrompt ?? EMPTY_PROMPT,
        references: shot.referenceVersionIds,
        assetNames: shot.assetNames ?? [],
        spec: video.spec,
        kind: 'grid',
      }),
    )
    .digest('hex');
}

export function storyboardImageNeedsReview(shot: BoardShot, video: Video): boolean {
  return (
    !!shot.adoptedVersionId && shot.adoptedSourceSignature !== storyboardSignature(shot, video)
  );
}

/** 关键帧的来源签名：本段简述、该镜头文字、参考素材和画幅；改其他镜头不影响这一张。 */
export function keyframeSignature(shot: BoardShot, beat: ShotBeat, video: Video): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        description: shot.description,
        text: beat.text,
        references: shot.referenceVersionIds,
        spec: video.spec,
      }),
    )
    .digest('hex');
}

/** 段尾帧按最后一个镜头算签名：改了本段简述、最后一个镜头文字、参考素材或画幅就需要复核。 */
export function lastFrameNeedsReview(shot: BoardShot, video: Video): boolean {
  const lastBeat = shot.shots.at(-1);
  return (
    !!lastBeat &&
    !!shot.lastFrame?.adoptedVersionId &&
    shot.lastFrame.adoptedSignature !== keyframeSignature(shot, lastBeat, video)
  );
}

export function keyframeNeedsReview(shot: BoardShot, beat: ShotBeat, video: Video): boolean {
  const keyframe = beat.keyframe;
  return (
    !!keyframe?.adoptedVersionId &&
    keyframe.adoptedSignature !== keyframeSignature(shot, beat, video)
  );
}
