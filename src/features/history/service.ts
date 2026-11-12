import { voiceOverridesFromSnapshot, voiceSignature } from '../../shared/segment-voices';
import type { StudioDb } from '../../storage/database';
import { usesBoardShots } from '../../shared/production-flows';
import type { ProjectService } from '../projects/service';
import type { ContinuousService } from '../continuous/service';
import { assertStoryboardSource, invalidateStoryboardDependents } from '../storyboard/continuation';
import { assertBoardPlanSource } from '../storyboard/plan-source';
import { removeGenerationResult } from './result-removal';
import {
  assert,
  type Job,
  type GenerationResult,
  type Video,
  type Segment,
} from '../../shared/domain';
export class HistoryService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private continuous?: ContinuousService,
  ) {}
  list(input: {
    videoId: string;
    segmentId?: string;
    scope?: 'segment' | 'video' | 'composition';
    offset?: number;
  }) {
    this.db.require('video', input.videoId);
    const jobs = this.db
      .list<Job>('job')
      .filter(
        (j) => j.videoId === input.videoId && (!input.segmentId || j.segmentId === input.segmentId),
      )
      .reverse();
    return {
      items: jobs
        .slice(input.offset ?? 0, (input.offset ?? 0) + 30)
        .map((j) => ({ ...j, results: this.db.list<GenerationResult>('result', j.id) })),
      total: jobs.length,
      compositions: this.db.list('composition', input.videoId).reverse(),
    };
  }
  adopt(input: { videoId: string; segmentId: string; resultId: string }) {
    const video = this.db.require<Video>('video', input.videoId);
    if (video.productionMode === 'continuous') {
      assert(this.continuous, 'INVALID_MODE');
      const s = this.db.require<Segment>('segment', input.segmentId);
      return this.continuous.adoptCandidate({ ...input, expectedRevision: s.revision });
    }
    const r = this.db.require<GenerationResult>('result', input.resultId),
      s = this.db.require<Segment>('segment', input.segmentId),
      v = this.db.require<Video>('video', input.videoId),
      j = this.db.require<Job>('job', r.jobId);
    assert(
      r.videoId === v.id && s.videoId === v.id && r.segmentId === s.id,
      'VIDEO_MISMATCH',
      '结果不属于当前视频段落。',
    );
    assert(j.status === 'succeeded', 'JOB_INCOMPLETE', '任务尚未全部完成，请等待成功后采用结果。');
    const storyboard = usesBoardShots(v);
    if (storyboard) assertBoardPlanSource(this.db, s);
    if (storyboard && s.continuationSource) {
      assertStoryboardSource(this.db, s);
      assert(
        JSON.stringify(j.snapshot.continuationSource) === JSON.stringify(s.continuationSource),
        'SOURCE_RESULT_CHANGED',
        '此结果使用了旧的接续来源，请重新生成。',
      );
    } else if (storyboard)
      assert(!j.snapshot.continuationSource, 'SOURCE_RESULT_CHANGED', '此结果使用了旧的接续来源。');
    const durationUs = Math.round((r.info?.durationSeconds ?? 0) * 1e6);
    const selection =
      s.adoptedResultId === r.id && s.adoptedSelection?.resultId === r.id
        ? s.adoptedSelection
        : Number.isSafeInteger(durationUs) && durationUs > 0
          ? { resultId: r.id, inUs: 0, outUs: durationUs }
          : undefined;
    return this.db.transaction(() => {
      const segment = this.db.put(
        'segment',
        s.id,
        {
          ...s,
          adoptedResultId: r.id,
          ...(storyboard
            ? { adoptedSelection: selection, continuityState: 'confirmed' as const }
            : {}),
          confirmedRevision:
            s.confirmedRevision === s.revision ? s.revision + 1 : s.confirmedRevision,
        },
        s.revision,
      ).data;
      if (
        s.adoptedResultId !== r.id ||
        JSON.stringify(s.adoptedSelection) !== JSON.stringify(selection)
      ) {
        if (storyboard) invalidateStoryboardDependents(this.db, segment);
        this.db.put(
          'video',
          v.id,
          { ...v, stageStates: this.projects.invalidate(v.stageStates, 'review') },
          v.revision,
        );
      }
      return segment;
    });
  }
  /** 彻底删除一个未采用的生成版本，规则见 result-removal.ts。 */
  deleteResult(input: { videoId: string; resultId: string }) {
    return removeGenerationResult(this.db, input);
  }
  restore(input: { videoId: string; resultId: string }) {
    const r = this.db.require<GenerationResult>('result', input.resultId);
    assert(r.videoId === input.videoId && r.segmentId, 'VIDEO_MISMATCH');
    const s = this.db.require<Segment>('segment', r.segmentId),
      j = this.db.require<Job>('job', r.jobId);
    // 快照带了音色时一并恢复：按当时的音色设置段落覆盖，并记录当时的签名；
    // 没有音色的旧任务不动现有覆盖。
    const snapshotVoices = j.snapshot.voices;
    const workspace = snapshotVoices ? this.projects.workspace(input.videoId) : undefined;
    const voiceRestore =
      snapshotVoices && workspace
        ? {
            voiceOverrides: voiceOverridesFromSnapshot({
              references: j.snapshot.references,
              voices: snapshotVoices,
              assets: workspace.assets,
              versions: workspace.assetVersions,
            }),
            promptsVoiceSignature: voiceSignature(snapshotVoices),
          }
        : {};
    return this.projects.saveSegment({
      ...s,
      generationMode: j.snapshot.mode ?? s.generationMode,
      promptsForMode: j.snapshot.mode,
      description: j.snapshot.description,
      prompts: j.snapshot.prompts,
      references: j.snapshot.references,
      ...voiceRestore,
    });
  }
}
