import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Segment,
  type Video,
  type Job,
  type GenerationResult,
} from '../../shared/domain';
import type { FramePoint } from './types';
export function firstSourceIdentity(video: Video, segment: Segment): import('./types').FirstSource {
  const mode = segment.generationMode ?? 'T2VA';
  assert(mode === 'T2VA' || mode === 'I2VA', 'INVALID_MODE');
  return {
    mode,
    brief: video.brief,
    motionIntent: video.continuous?.motionIntent ?? '',
    description: segment.description,
    references: mode === 'T2VA' ? [] : segment.references,
  };
}
export function sourceSignature(segment: Segment, point: FramePoint) {
  const selected = segment.adoptedSelection;
  assert(
    selected &&
      segment.adoptedResultId === selected.resultId &&
      point.ptsUs >= selected.inUs &&
      point.endUs <= selected.outUs,
    'SOURCE_RESULT_CHANGED',
    '接续点已不在上一段采用区间内。',
  );
  return createHash('sha256')
    .update(
      JSON.stringify({
        segmentId: segment.id,
        shotId: segment.shotId,
        resultId: selected.resultId,
        inUs: selected.inUs,
        outUs: point.endUs,
        upstream: segment.continuationSource ?? null,
        point,
      }),
    )
    .digest('hex');
}
export function assertContinuationSource(db: StudioDb, segment: Segment) {
  const seen = new Set<string>();
  let current = segment;
  while (current.continuationSource) {
    assert(!seen.has(current.id), 'DEPENDENCY_CYCLE');
    seen.add(current.id);
    const src = current.continuationSource,
      parent = db.require<Segment>('segment', src.segmentId);
    assert(
      current.active &&
        parent.active &&
        parent.videoId === current.videoId &&
        parent.shotId === current.shotId &&
        src.shotId === parent.shotId &&
        parent.order < current.order &&
        parent.adoptedResultId === src.resultId &&
        parent.continuityState === 'confirmed',
      'SOURCE_RESULT_CHANGED',
      '上游结果已变化，请重新选择接续点。',
    );
    assert(
      sourceSignature(parent, src.point) === src.sourceSignature,
      'SOURCE_RESULT_CHANGED',
      '接续来源已变化，请重新核对。',
    );
    current = parent;
  }
  if (segment.continuationSource) {
    assert(current.adoptedResultId, 'SOURCE_RESULT_CHANGED');
    const r = db.require<GenerationResult>('result', current.adoptedResultId),
      job = db.require<Job>('job', r.jobId);
    assert(
      JSON.stringify(job.snapshot.firstSource) ===
        JSON.stringify(firstSourceIdentity(db.require<Video>('video', current.videoId), current)),
      'SOURCE_RESULT_CHANGED',
      '首段来源已变化，请重新核对整个接续链。',
    );
  }
}
export function invalidateDescendants(db: StudioDb, videoId: string, segmentId: string) {
  const remaining = db.list<Segment>('segment', videoId).filter((s) => s.active),
    invalid = new Set([segmentId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of remaining)
      if (
        s.continuationSource &&
        invalid.has(s.continuationSource.segmentId) &&
        !invalid.has(s.id)
      ) {
        invalid.add(s.id);
        db.put(
          'segment',
          s.id,
          { ...s, continuityState: 'needs_review', confirmedRevision: undefined },
          s.revision,
        );
        grew = true;
      }
  }
  const v = db.require<Video>('video', videoId);
  db.put(
    'video',
    v.id,
    { ...v, stageStates: { ...v.stageStates, plan: 'needs_update', export: 'needs_update' } },
    v.revision,
  );
}
