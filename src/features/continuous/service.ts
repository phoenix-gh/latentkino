import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Video,
  type Segment,
  type AssetVersion,
  type Job,
  type GenerationResult,
  type SeamConfirmation,
} from '../../shared/domain';
import type { ProjectService } from '../projects/service';
import type { FrameService } from '../media/frame-service';
import type { ClipSelection, ContinuousSettings, FrameSource } from './types';
import {
  assertContinuationSource,
  invalidateDescendants,
  sourceSignature,
  firstSourceIdentity,
} from './dependencies';
export class ContinuousService {
  private preparing = new Map<string, Promise<Segment>>();
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private frames: FrameService,
  ) {}
  private workspace(videoId: string) {
    const w = this.projects.workspace(videoId);
    assert(w.video.productionMode === 'continuous', 'INVALID_MODE');
    return w;
  }
  saveBrief(input: {
    videoId: string;
    expectedRevision: number;
    brief: string;
    settings: ContinuousSettings;
  }) {
    const w = this.workspace(input.videoId),
      v = w.video,
      c = input.settings;
    assert(v.revision === input.expectedRevision, 'REVISION_CONFLICT');
    assert(
      ['T2VA', 'I2VA'].includes(c.firstMode) && typeof c.motionIntent === 'string',
      'INVALID_MODE',
    );
    assert(
      c.targetSeconds === undefined || (Number.isFinite(c.targetSeconds) && c.targetSeconds > 0),
      'INVALID_DURATION',
    );
    if (c.firstMode === 'I2VA' && c.firstFrameVersionId) {
      const frame = this.db.require<AssetVersion>('asset_version', c.firstFrameVersionId);
      assert(frame.projectId === v.projectId, 'PROJECT_MISMATCH');
    }
    return this.db.transaction(() => {
      const saved = this.db.put(
        'video',
        v.id,
        {
          ...v,
          brief: input.brief,
          continuous: c,
          stageStates: {
            ...v.stageStates,
            brief: input.brief.trim() ? 'confirmed' : 'editing',
            plan: 'editing',
            export: 'needs_update',
          },
        },
        v.revision,
      ).data as Video;
      const first = w.segments[0];
      if (first) {
        const references =
          c.firstMode === 'I2VA' && c.firstFrameVersionId
            ? [{ assetVersionId: c.firstFrameVersionId, role: 'first_frame', slot: 0 }]
            : [];
        const shot = w.shots.find((shot) => shot.id === first.shotId);
        if (shot && (shot.description !== input.brief || shot.motionIntent !== c.motionIntent))
          this.db.put(
            'shot',
            shot.id,
            { ...shot, description: input.brief, motionIntent: c.motionIntent },
            shot.revision,
          );
        const changed =
          first.generationMode !== c.firstMode ||
          JSON.stringify(first.references) !== JSON.stringify(references) ||
          v.brief !== input.brief ||
          v.continuous?.motionIntent !== c.motionIntent;
        if (changed) {
          this.db.put(
            'segment',
            first.id,
            {
              ...first,
              generationMode: c.firstMode,
              references,
              description: first.continuousPlanned
                ? first.description
                : c.motionIntent || input.brief,
              confirmedRevision: undefined,
              continuityState: first.adoptedResultId ? 'needs_review' : 'draft',
            },
            first.revision,
          );
          invalidateDescendants(this.db, v.id, first.id);
        }
      }
      return this.db.require<Video>('video', saved.id);
    });
  }
  async ensureTailSource(input: { videoId: string; segmentId: string; expectedRevision: number }) {
    const w = this.workspace(input.videoId),
      segment = w.segments.find((s) => s.id === input.segmentId);
    assert(segment, 'NOT_FOUND');
    assert(segment.revision === input.expectedRevision, 'REVISION_CONFLICT');
    if (segment.order === 0) return segment;
    const previous = w.segments.find((s) => s.order === segment.order - 1);
    assert(
      previous?.adoptedResultId &&
        previous.adoptedSelection &&
        previous.continuityState === 'confirmed',
      'SOURCE_RESULT_CHANGED',
      '请先采用上一段结果，下一段会自动使用尾帧。',
    );
    assertContinuationSource(this.db, previous);
    let frameIndex: number | undefined;
    if (segment.continuationSource && segment.continuityState !== 'needs_review') {
      assertContinuationSource(this.db, segment);
      const src = segment.continuationSource;
      if (
        segment.references.length === 1 &&
        segment.references[0].role === 'first_frame' &&
        segment.references[0].assetVersionId === src.assetVersionId &&
        w.assetVersions.some((v) => v.id === src.assetVersionId)
      )
        return segment;
      frameIndex = src.point.index;
    }
    if (frameIndex === undefined) {
      const frames = await this.frames.index(input.videoId, previous.adoptedResultId),
        range = previous.adoptedSelection,
        tail = frames.points.filter((p) => p.ptsUs >= range.inUs && p.endUs <= range.outUs).at(-1);
      assert(tail, 'INVALID_RANGE', '上一段采用区间没有可用尾帧。');
      frameIndex = tail.index;
    }
    const fresh = this.workspace(input.videoId);
    assert(
      fresh.video.revision === w.video.revision &&
        fresh.segments.find((s) => s.id === segment.id)?.revision === segment.revision &&
        fresh.segments.find((s) => s.id === previous.id)?.revision === previous.revision,
      'REVISION_CONFLICT',
    );
    return this.prepareContinuation({
      videoId: input.videoId,
      sourceSegmentId: previous.id,
      sourceResultId: previous.adoptedResultId,
      frameIndex,
      expectedRevision: fresh.video.revision,
    });
  }
  prepareContinuation(input: {
    videoId: string;
    sourceSegmentId: string;
    sourceResultId: string;
    frameIndex: number;
    expectedRevision: number;
  }) {
    const key = JSON.stringify(input);
    let pending = this.preparing.get(key);
    if (!pending) {
      pending = this.prepare(input).finally(() => this.preparing.delete(key));
      this.preparing.set(key, pending);
    }
    return pending;
  }
  private async prepare(input: {
    videoId: string;
    sourceSegmentId: string;
    sourceResultId: string;
    frameIndex: number;
    expectedRevision: number;
  }) {
    const before = this.workspace(input.videoId),
      source = before.segments.find((s) => s.id === input.sourceSegmentId);
    assert(
      source?.adoptedResultId === input.sourceResultId && source.continuityState === 'confirmed',
      'SOURCE_RESULT_CHANGED',
      '请采用并确认上一段结果。',
    );
    assertContinuationSource(this.db, source);
    const existing =
      before.segments.find((s) => s.continuationSource?.segmentId === source.id) ??
      before.segments.find(
        (s) => s.continuousPlanned && s.order === source.order + 1 && !s.continuationSource,
      );
    assert(
      !existing?.adoptedResultId || existing.continuityState === 'needs_review',
      'NON_TERMINAL_SOURCE',
      '此位置已有确认的后续画面，请从最后一段继续延长。',
    );
    const same =
      existing?.continuationSource?.resultId === input.sourceResultId &&
      existing.continuationSource.point.index === input.frameIndex &&
      existing.continuityState !== 'needs_review';
    if (!same) assert(before.video.revision === input.expectedRevision, 'REVISION_CONFLICT');
    assert(
      !before.segments.some(
        (s) => s.order > source.order && !s.continuationSource && !s.continuousPlanned,
      ),
      'INVALID_SOURCE',
    );
    const extracted = await this.frames.extract({
      videoId: input.videoId,
      resultId: input.sourceResultId,
      index: input.frameIndex,
    });
    if (
      same &&
      existing!.continuationSource!.assetVersionId === extracted.version.id &&
      existing!.references.length === 1 &&
      existing!.references[0].assetVersionId === extracted.version.id &&
      existing!.references[0].role === 'first_frame'
    ) {
      const current = this.db.require<Segment>('segment', existing!.id);
      assert(
        current.revision === existing!.revision,
        'SOURCE_RESULT_CHANGED',
        '准备期间段落变化，请重新选择接续帧。',
      );
      assertContinuationSource(this.db, current);
      return current;
    }
    return this.db.transaction(() => {
      const fresh = this.workspace(input.videoId),
        parent = fresh.segments.find((s) => s.id === source.id);
      assert(
        fresh.video.revision === input.expectedRevision && parent?.revision === source.revision,
        'SOURCE_RESULT_CHANGED',
        '提帧期间来源变化，请重新选择。',
      );
      assertContinuationSource(this.db, parent);
      const src: FrameSource = {
        kind: 'frame',
        shotId: parent.shotId,
        segmentId: parent.id,
        resultId: input.sourceResultId,
        sourceRevision: parent.revision,
        sourceSignature: sourceSignature(parent, extracted.point),
        point: extracted.point,
        assetVersionId: extracted.version.id,
      };
      const current = existing
        ? this.db.require<Segment>('segment', existing.id)
        : this.projects.newSegment(
            input.videoId,
            parent.order + 1,
            `续接 ${parent.order + 2}`,
            parent.plannedSeconds,
            fresh.video.continuous?.motionIntent || fresh.video.brief,
            parent.shotId,
          );
      if (existing)
        assert(
          current.revision === existing.revision,
          'REVISION_CONFLICT',
          '准备接续帧期间段落已修改，请重试。',
        );
      const saved = this.db.put(
        'segment',
        current.id,
        {
          ...current,
          continuationSource: src,
          generationMode: 'I2VA',
          references: [{ assetVersionId: extracted.version.id, role: 'first_frame', slot: 0 }],
          candidateSelection: undefined,
          continuityState: 'draft',
          confirmedRevision: undefined,
        },
        current.revision,
      ).data as Segment;
      invalidateDescendants(this.db, input.videoId, current.id);
      return saved;
    });
  }
  async adoptCandidate(input: {
    videoId: string;
    segmentId: string;
    resultId: string;
    selection?: ClipSelection;
    expectedRevision: number;
    autoConfirm?: boolean;
  }) {
    const w = this.workspace(input.videoId),
      s = w.segments.find((s) => s.id === input.segmentId),
      r = this.db.require<GenerationResult>('result', input.resultId),
      job = this.db.require<Job>('job', r.jobId);
    assert(
      s &&
        r.videoId === w.video.id &&
        r.segmentId === s.id &&
        r.projectId === w.project.id &&
        job.status === 'succeeded',
      'INVALID_RESULT',
    );
    assert(s.revision === input.expectedRevision, 'REVISION_CONFLICT');
    if (s.continuationSource) {
      assertContinuationSource(this.db, s);
      assert(
        JSON.stringify(job.snapshot.continuationSource) === JSON.stringify(s.continuationSource),
        'SOURCE_RESULT_CHANGED',
        '候选结果基于旧的接续来源。',
      );
    } else
      assert(
        JSON.stringify(job.snapshot.firstSource) ===
          JSON.stringify(firstSourceIdentity(w.video, s)),
        'SOURCE_RESULT_CHANGED',
        '此结果使用了旧的创意、生成方式或起始图，请重新生成或恢复对应来源。',
      );
    const index = await this.frames.index(input.videoId, r.id),
      selection = input.selection ?? { resultId: r.id, inUs: 0, outUs: index.points.at(-1)!.endUs };
    assert(selection.resultId === r.id, 'INVALID_RESULT');
    await this.frames.assertSelection(input.videoId, r.id, selection);
    return this.db.transaction(() => {
      const current = this.db.require<Segment>('segment', s.id);
      assert(current.revision === input.expectedRevision, 'REVISION_CONFLICT');
      assertContinuationSource(this.db, current);
      if (!current.continuationSource)
        assert(
          JSON.stringify(job.snapshot.firstSource) ===
            JSON.stringify(
              firstSourceIdentity(this.db.require<Video>('video', input.videoId), current),
            ),
          'SOURCE_RESULT_CHANGED',
          '采用期间来源已变化，请重新核对。',
        );
      const patch = s.continuationSource
        ? { candidateSelection: selection }
        : {
            adoptedSelection: selection,
            adoptedResultId: r.id,
            continuityState: 'confirmed' as const,
          };
      const saved = this.db.put('segment', s.id, { ...current, ...patch }, current.revision)
        .data as Segment;
      if (!s.continuationSource) invalidateDescendants(this.db, w.video.id, s.id);
      if (s.continuationSource && input.autoConfirm) {
        this.confirmSeam({
          videoId: w.video.id,
          segmentId: s.id,
          expectedRevision: saved.revision,
        });
        return this.db.require<Segment>('segment', s.id);
      }
      return saved;
    });
  }
  confirmSeam(input: {
    videoId: string;
    segmentId: string;
    expectedRevision: number;
  }): SeamConfirmation {
    return this.db.transaction(() => {
      const w = this.workspace(input.videoId),
        s = w.segments.find((s) => s.id === input.segmentId);
      assert(
        s && s.continuationSource && s.candidateSelection,
        'CANDIDATE_REQUIRED',
        '请先选择后段候选与采用区间。',
      );
      assert(s.revision === input.expectedRevision, 'REVISION_CONFLICT');
      assertContinuationSource(this.db, s);
      const src = s.continuationSource,
        parent = this.db.require<Segment>('segment', src.segmentId),
        previous = { ...parent.adoptedSelection!, outUs: src.point.endUs },
        next = s.candidateSelection;
      const result = this.db.require<GenerationResult>('result', next.resultId),
        job = this.db.require<Job>('job', result.jobId);
      assert(
        job.status === 'succeeded' &&
          JSON.stringify(job.snapshot.continuationSource) === JSON.stringify(src),
        'SOURCE_RESULT_CHANGED',
      );
      const seam = this.db.put(
        'seam',
        randomUUID(),
        {
          videoId: w.video.id,
          previousSegmentId: parent.id,
          nextSegmentId: s.id,
          source: src,
          previous,
          next,
        },
        0,
        w.video.id,
      ).data as SeamConfirmation;
      this.db.put('segment', parent.id, { ...parent, adoptedSelection: previous }, parent.revision);
      this.db.put(
        'segment',
        s.id,
        {
          ...s,
          adoptedSelection: next,
          adoptedResultId: next.resultId,
          candidateSelection: undefined,
          continuityState: 'confirmed',
        },
        s.revision,
      );
      invalidateDescendants(this.db, w.video.id, s.id);
      return seam;
    });
  }
  discardDraft(input: { videoId: string; segmentId: string; expectedRevision: number }) {
    return this.db.transaction(() => {
      const w = this.workspace(input.videoId),
        s = w.segments.find((s) => s.id === input.segmentId);
      assert(
        s && s.continuationSource && !s.adoptedResultId,
        'INVALID_SEGMENT',
        '已确认段落不能作为草稿放弃。',
      );
      assert(s.revision === input.expectedRevision, 'REVISION_CONFLICT');
      assert(!w.segments.some((x) => x.continuationSource?.segmentId === s.id), 'HAS_DEPENDENTS');
      assert(
        !w.jobs.some(
          (j) =>
            j.segmentId === s.id &&
            [
              'created',
              'waiting_instance',
              'waiting_service',
              'uploading',
              'submitting',
              'queued',
              'running',
              'downloading',
              'unknown',
            ].includes(j.status),
        ),
        'JOB_ACTIVE',
      );
      this.db.put(
        'segment',
        s.id,
        s.continuousPlanned
          ? {
              ...s,
              continuationSource: undefined,
              references: [],
              candidateSelection: undefined,
              prompts: { zh: '', en: '', submitLanguage: 'en', syncState: 'synced' },
              continuityState: 'draft',
            }
          : { ...s, active: false },
        s.revision,
      );
    });
  }
}
