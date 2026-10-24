import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Segment, type Video } from '../../shared/domain';
import type { BoardShot } from './types';

export function boardPlanSignature(shot: BoardShot, video: Video) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: shot.id,
        active: shot.active,
        order: shot.order,
        title: shot.title,
        description: shot.description,
        motionIntent: shot.motionIntent,
        seconds: shot.seconds,
        references: shot.referenceVersionIds,
        assetNames: shot.assetNames ?? [],
        image: shot.adoptedVersionId,
        adoptedSourceSignature: shot.adoptedSourceSignature,
        prompt: shot.imagePrompt,
        spec: video.spec,
      }),
    )
    .digest('hex');
}
export function invalidateBoardPlanSegments(db: StudioDb, videoId: string): void {
  db.transaction(() => {
    const video = db.require<Video>('video', videoId);
    if ((video.productionMode ?? 'storyboard') !== 'storyboard') return;
    for (const segment of db.list<Segment>('segment', videoId)) {
      const source = segment.planSource;
      if (!segment.active || !source?.boardShotId) continue;
      const shot = db.get<BoardShot>('board_shot', source.boardShotId)?.data;
      if (
        shot?.active &&
        shot.videoId === videoId &&
        source.boardSignature === boardPlanSignature(shot, video)
      )
        continue;
      if (segment.confirmedRevision === undefined && segment.continuityState === 'needs_review')
        continue;
      // Preserve adopted results for history, but exclude them from ready-state and
      // automatic edit seeding until the changed board has been planned again.
      db.put(
        'segment',
        segment.id,
        { ...segment, confirmedRevision: undefined, continuityState: 'needs_review' },
        segment.revision,
      );
    }
  });
}
export function assertBoardPlanSource(db: StudioDb, segment: Segment) {
  const source = segment.planSource;
  if (!source?.boardShotId) return;
  const shot = db.get<BoardShot>('board_shot', source.boardShotId)?.data,
    video = db.require<Video>('video', segment.videoId);
  assert(
    shot &&
      shot.active &&
      shot.videoId === video.id &&
      source.boardSignature === boardPlanSignature(shot, video),
    'STORYBOARD_CHANGED',
    '分镜已修改，请重新规划视频段落后再生成。',
  );
}
