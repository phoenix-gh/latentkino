/** 本地制作记录以 SQLite 为准；切换只处理草稿，绝不删除任务历史或媒体。 */
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Entity, type Job, type GenerationResult } from '../../shared/domain';
import { h3ToolInputSchema } from '../h3-tool/schema';
import { videoRecordInputFingerprint } from './draft-state';
import type { H3ToolInput } from '../h3-tool/types';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { emptyStoryboard, hasStoryboardContent } from '../h3-tool/storyboard-state';
import { removeVideoRecord } from './removal';

interface VideoRecord extends Entity {
  name?: string;
  input?: H3ToolInput;
  workingInput?: H3ToolInput;
  selectedJobId?: string;
  savedStamp?: string;
  savedAt?: string;
}
export interface VideoRecordSummary {
  id: string;
  revision: number;
  name: string;
  updatedAt: string;
  jobCount: number;
  saved: boolean;
}
// 视频制作记录的数据库类型，与任务快照中的记录 ID 对应。
const RECORD_KIND = 'h3_video_archive';
const recordInput = z.object({
  input: h3ToolInputSchema,
  selectedJobId: z.string().uuid().optional(),
});

function statusOf(
  archiveId: string,
  jobs: Pick<Job, 'id' | 'revision' | 'updatedAt' | 'status' | 'followUpStoppedAt'>[],
  results: Pick<GenerationResult, 'id' | 'revision' | 'updatedAt'>[],
) {
  const revisions = [
    ...jobs.map((job) => ['job', job.id, job.revision, job.updatedAt]),
    ...results.map((result) => ['result', result.id, result.revision, result.updatedAt]),
  ].sort((left, right) => String(left[1]).localeCompare(String(right[1])));
  return {
    stamp: createHash('sha256').update(JSON.stringify({ archiveId, revisions })).digest('hex'),
    jobCount: jobs.length,
    active: jobs.some(isJobFollowUpActive),
  };
}
export class VideoRecordService {
  constructor(private db: StudioDb) {}

  prepare(raw: { recordId: string }) {
    const recordId = z.string().uuid().parse(raw.recordId);
    if (!this.db.get(RECORD_KIND, recordId)) this.db.put(RECORD_KIND, recordId, {});
    return this.status({ recordId });
  }

  status(raw: { recordId: string }) {
    const archiveId = z.string().uuid().parse(raw.recordId);
    const jobs = this.db
      .listProjection<
        Pick<Job, 'id' | 'revision' | 'updatedAt' | 'status' | 'followUpStoppedAt'> & {
          archiveId: string;
          toolKind: string;
        }
      >('job', {
        id: 'id',
        revision: 'revision',
        updatedAt: 'updatedAt',
        status: 'status',
        followUpStoppedAt: 'followUpStoppedAt',
        archiveId: 'snapshot.tool.input.archiveId',
        toolKind: 'snapshot.tool.kind',
      })
      .filter(
        (job) =>
          job.archiveId === archiveId &&
          ['h3-video', 'h3-board', 'h3-image'].includes(job.toolKind),
      );
    const jobIds = new Set(jobs.map((job) => job.id));
    const results = this.db
      .listProjection<Pick<GenerationResult, 'id' | 'revision' | 'updatedAt' | 'jobId'>>('result', {
        id: 'id',
        revision: 'revision',
        updatedAt: 'updatedAt',
        jobId: 'jobId',
      })
      .filter((result) => jobIds.has(result.jobId));
    return statusOf(archiveId, jobs, results);
  }

  checkpoint(raw: { input: H3ToolInput; selectedJobId?: string }) {
    const value = recordInput.parse(raw);
    const archiveId = z.string().uuid().parse(value.input.archiveId);
    const previous = this.db.get<VideoRecord>(RECORD_KIND, archiveId)?.data;
    if (
      previous?.workingInput &&
      videoRecordInputFingerprint(previous.workingInput) ===
        videoRecordInputFingerprint(value.input) &&
      previous.selectedJobId === value.selectedJobId
    )
      return true;
    this.db.put(RECORD_KIND, archiveId, {
      ...previous,
      workingInput: value.input,
      selectedJobId: value.selectedJobId,
    });
    return true;
  }
  save(raw: { input: H3ToolInput; name: string; selectedJobId?: string }) {
    const value = recordInput.extend({ name: z.string().trim().min(1).max(80) }).parse(raw);
    const archiveId = z.string().uuid().parse(value.input.archiveId);
    const previous = this.db.get<VideoRecord>(RECORD_KIND, archiveId)?.data;
    const status = this.status({ recordId: archiveId });
    this.db.put(RECORD_KIND, archiveId, {
      ...previous,
      name: value.name,
      input: value.input,
      workingInput: value.input,
      selectedJobId: value.selectedJobId,
      savedStamp: status.stamp,
      savedAt: new Date().toISOString(),
    });
    return { name: value.name, stamp: status.stamp };
  }
  leave(raw: { input: H3ToolInput; selectedJobId?: string; discardChanges: boolean }) {
    const value = recordInput.extend({ discardChanges: z.boolean() }).parse(raw);
    const archiveId = z.string().uuid().parse(value.input.archiveId);
    assert(
      !this.status({ recordId: archiveId }).active,
      'VIDEO_RECORD_BUSY',
      '当前制作仍有任务进行中，请等待完成或先取消任务。',
    );
    const previous = this.db.get<VideoRecord>(RECORD_KIND, archiveId)?.data;
    // 未命名制作没有保存基线时保留恢复草稿；已有保存基线只撤销输入编辑。
    return this.checkpoint({
      input: value.discardChanges && previous?.input ? previous.input : value.input,
      selectedJobId: value.selectedJobId,
    });
  }
  list(): VideoRecordSummary[] {
    return this.db
      .list<VideoRecord>(RECORD_KIND)
      .map((record) => {
        const status = this.status({ recordId: record.id });
        const input = record.workingInput ?? record.input;
        const meaningful = !!(
          record.name ||
          status.jobCount ||
          input?.prompt.trim() ||
          input?.references.length ||
          input?.firstFrame ||
          input?.lastFrame ||
          input?.shots?.length ||
          hasStoryboardContent(input?.storyboard)
        );
        return {
          id: record.id,
          revision: record.revision,
          name: record.name ?? (input?.prompt.trim().slice(0, 40) || '未命名视频'),
          updatedAt: record.updatedAt,
          jobCount: status.jobCount,
          saved: !!record.savedAt || !!record.input,
          meaningful,
        };
      })
      .filter((record) => record.meaningful)
      .map(({ meaningful: _meaningful, ...record }) => record)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }
  remove(raw: { recordId: string; expectedRevision: number }) {
    const input = z
      .object({
        recordId: z.string().uuid(),
        expectedRevision: z.number().int().positive(),
      })
      .parse(raw);
    return removeVideoRecord(this.db, input);
  }
  open(raw: { recordId: string }) {
    const archiveId = z.string().uuid().parse(raw.recordId);
    const record = this.db.require<VideoRecord>(RECORD_KIND, archiveId);
    const parsed = h3ToolInputSchema.parse(record.workingInput ?? record.input);
    const input = { ...parsed, storyboard: parsed.storyboard ?? emptyStoryboard(randomUUID()) };
    const savedInput = record.input
      ? { ...record.input, storyboard: record.input.storyboard ?? input.storyboard }
      : undefined;
    if (!parsed.storyboard)
      this.db.put(RECORD_KIND, archiveId, { ...record, workingInput: input, input: savedInput });
    return {
      input: { ...input, archiveId },
      name: record.name,
      selectedJobId: record.selectedJobId,
      savedInput: savedInput ? videoRecordInputFingerprint(savedInput) : undefined,
      savedStamp:
        record.savedStamp ?? (savedInput ? this.status({ recordId: archiveId }).stamp : undefined),
      ...this.status({ recordId: archiveId }),
    };
  }
}
