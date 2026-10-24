import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Segment, type Video, type GenerationResult } from '../../shared/domain';
import type { ProjectService } from '../projects/service';
import type { AssetService } from '../assets/service';
import type { FramePoint } from '../continuous/types';
import { FrameService } from '../media/frame-service';

function isPart(s: Segment) {
  return s.planSource?.autoContinue === true && s.planSource.partIndex > 0;
}
function manualFrame(s: Segment) {
  return s.references.some(
    (r) => r.role === 'first_frame' && r.assetVersionId !== s.continuationSource?.assetVersionId,
  );
}
function previousPart(db: StudioDb, s: Segment) {
  const previous = db
    .list<Segment>('segment', s.videoId)
    .filter((p) => p.active && p.order < s.order)
    .sort((a, b) => b.order - a.order)[0];
  assert(
    previous &&
      previous.shotId === s.shotId &&
      previous.planSource?.partIndex === s.planSource!.partIndex - 1,
    'SOURCE_REQUIRED',
    '请先采用同一镜头上一段的结果。',
  );
  return previous;
}
// Only the adopted clip and selected frame identify a source. Prompt edits and
// unrelated shots must not invalidate an otherwise identical continuation.
export function storyboardSourceSignature(parent: Segment, point: FramePoint) {
  assert(parent.adoptedResultId, 'SOURCE_RESULT_CHANGED');
  const range = parent.adoptedSelection;
  assert(
    !range ||
      (range.resultId === parent.adoptedResultId &&
        point.ptsUs >= range.inUs &&
        point.endUs <= range.outUs),
    'SOURCE_RESULT_CHANGED',
  );
  return createHash('sha256')
    .update(
      JSON.stringify({
        segmentId: parent.id,
        shotId: parent.shotId,
        resultId: parent.adoptedResultId,
        range: range ? { inUs: range.inUs, outUs: range.outUs } : null,
        point,
      }),
    )
    .digest('hex');
}

export function assertStoryboardSource(db: StudioDb, segment: Segment): void {
  const video = db.require<Video>('video', segment.videoId);
  if ((video.productionMode ?? 'storyboard') !== 'storyboard') return;
  let current = segment;
  const seen = new Set<string>();
  while (current.continuationSource) {
    assert(!seen.has(current.id), 'DEPENDENCY_CYCLE');
    seen.add(current.id);
    const src = current.continuationSource;
    assert(current.active && isPart(current) && !manualFrame(current), 'SOURCE_RESULT_CHANGED');
    const parent = previousPart(db, current);
    assert(
      parent.id === src.segmentId &&
        parent.shotId === src.shotId &&
        parent.adoptedResultId === src.resultId &&
        parent.continuityState !== 'needs_review',
      'SOURCE_RESULT_CHANGED',
    );
    assert(
      storyboardSourceSignature(parent, src.point) === src.sourceSignature,
      'SOURCE_RESULT_CHANGED',
      '上一段采用结果或区间已变化，请重新准备尾帧。',
    );
    assert(
      current.generationMode === 'I2VA' &&
        current.references.some(
          (r) => r.role === 'first_frame' && r.assetVersionId === src.assetVersionId,
        ),
      'SOURCE_RESULT_CHANGED',
    );
    current = parent;
  }
  assert(
    !isPart(current) || manualFrame(current),
    'SOURCE_REQUIRED',
    '请先准备同一镜头上一段的尾帧。',
  );
}

export function invalidateStoryboardDependents(db: StudioDb, parent: Segment) {
  const remaining = db
      .list<Segment>('segment', parent.videoId)
      .filter((s) => s.active && s.shotId === parent.shotId),
    invalid = new Set([parent.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of remaining) {
      if (invalid.has(s.id) || manualFrame(s)) continue;
      const previous = remaining.find(
        (p) => p.planSource?.partIndex === (s.planSource?.partIndex ?? 0) - 1 && p.order < s.order,
      );
      if (
        (s.continuationSource && invalid.has(s.continuationSource.segmentId)) ||
        (isPart(s) && previous && invalid.has(previous.id))
      ) {
        db.put(
          'segment',
          s.id,
          { ...s, confirmedRevision: undefined, continuityState: 'needs_review' },
          s.revision,
        );
        invalid.add(s.id);
        changed = true;
      }
    }
  }
}

export class StoryboardContinuation {
  private frames: FrameService;
  private pending = new Map<string, Promise<Segment>>();
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    assets: AssetService,
  ) {
    this.frames = new FrameService(db, assets);
  }
  ensure(input: { videoId: string; segmentId: string }): Promise<Segment> {
    const key = JSON.stringify(input);
    let task = this.pending.get(key);
    if (!task) {
      task = this.prepare(input).finally(() => this.pending.delete(key));
      this.pending.set(key, task);
    }
    return task;
  }
  private async prepare(input: { videoId: string; segmentId: string }): Promise<Segment> {
    const video = this.db.require<Video>('video', input.videoId),
      s = this.db.require<Segment>('segment', input.segmentId);
    assert(s.videoId === video.id && s.active, 'VIDEO_MISMATCH');
    if ((video.productionMode ?? 'storyboard') !== 'storyboard') return s;
    if (!isPart(s) || manualFrame(s)) {
      if (!s.continuationSource) return s;
      return this.db.put(
        'segment',
        s.id,
        {
          ...s,
          continuationSource: undefined,
          dependsOn: undefined,
          references: s.references.filter(
            (r) => r.assetVersionId !== s.continuationSource!.assetVersionId,
          ),
          confirmedRevision: undefined,
        },
        s.revision,
      ).data;
    }
    const parent = previousPart(this.db, s);
    assert(
      parent.adoptedResultId && parent.continuityState !== 'needs_review',
      'SOURCE_REQUIRED',
      '请先采用同一镜头上一段的结果。',
    );
    assertStoryboardSource(this.db, parent);
    const result = this.db.require<GenerationResult>('result', parent.adoptedResultId);
    assert(result.segmentId === parent.id && result.videoId === video.id, 'VIDEO_MISMATCH');
    const { points } = await this.frames.index(video.id, result.id),
      range = parent.adoptedSelection;
    assert(!range || range.resultId === result.id, 'SOURCE_RESULT_CHANGED');
    const tail = points
      .filter((p) => !range || (p.ptsUs >= range.inUs && p.endUs <= range.outUs))
      .at(-1);
    assert(tail, 'INVALID_RANGE', '上一段采用区间没有可用尾帧。');
    const signature = storyboardSourceSignature(parent, tail),
      extracted = await this.frames.extract({
        videoId: video.id,
        resultId: result.id,
        index: tail.index,
      });
    return this.db.transaction(() => {
      const current = this.db.require<Segment>('segment', s.id),
        fresh = previousPart(this.db, current);
      assert(
        current.revision === s.revision &&
          fresh.id === parent.id &&
          storyboardSourceSignature(fresh, tail) === signature,
        'SOURCE_RESULT_CHANGED',
        '提帧期间来源已变化，请重试。',
      );
      assertStoryboardSource(this.db, fresh);
      const references = [{ assetVersionId: extracted.version.id, role: 'first_frame', slot: 0 }];
      if (
        current.continuationSource?.sourceSignature === signature &&
        current.continuationSource.assetVersionId === extracted.version.id &&
        current.generationMode === 'I2VA' &&
        JSON.stringify(current.references) === JSON.stringify(references)
      )
        return current;
      const source = {
        kind: 'frame' as const,
        shotId: fresh.shotId,
        segmentId: fresh.id,
        resultId: result.id,
        sourceRevision: fresh.revision,
        sourceSignature: signature,
        point: tail,
        assetVersionId: extracted.version.id,
      };
      const sourceChanged =
        !!current.continuationSource && current.continuationSource.sourceSignature !== signature;
      // Preparing a new input does not make an already adopted, old output valid.
      const continuityState = current.adoptedResultId
        ? sourceChanged || current.continuityState === 'needs_review'
          ? 'needs_review'
          : current.continuityState
        : 'draft';
      const saved = this.db.put(
        'segment',
        s.id,
        {
          ...current,
          continuationSource: source,
          dependsOn: fresh.id,
          generationMode: 'I2VA' as const,
          references,
          continuityState,
          confirmedRevision:
            current.confirmedRevision === current.revision && !sourceChanged
              ? current.revision + 1
              : undefined,
        },
        current.revision,
      ).data as Segment;
      if (current.continuationSource && current.continuationSource.sourceSignature !== signature) {
        invalidateStoryboardDependents(this.db, saved);
        const v = this.db.require<Video>('video', video.id);
        this.db.put(
          'video',
          v.id,
          { ...v, stageStates: this.projects.invalidate(v.stageStates, 'review') },
          v.revision,
        );
      }
      return saved;
    });
  }
}
