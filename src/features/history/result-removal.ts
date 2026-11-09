/**
 * 彻底删除一个生成版本（生成结果）：结果记录、素材栏里对应的剪辑素材、派生缓存，
 * 以及删除后不再被任何记录引用的视频文件（数据库记录与磁盘文件）。
 * 这次生成只剩这一个结果时，生成任务也一起删除，历史里不再出现这个版本。
 *
 * 不能删除的情况：
 * - 段落当前采用的版本；
 * - 成片剪辑的时间轴上正在使用的版本（片段会失去素材）；
 * - 还被其他内容引用的版本（例如接续生成的来源、成片合成、由它生成的素材）。
 * 只出现在所属生成任务、剪辑素材栏条目和派生缓存里的引用不算，删除时一并清理。
 */
import { assert, type GenerationResult, type Job, type Segment } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import type { StudioDb } from '../../storage/database';
import {
  DERIVED_KINDS,
  removeRecordsAndOrphans,
  unlinkFiles,
  type RecordTreeRemoval,
} from '../projects/project-removal';
import type { EditDocument, EditSource } from '../editing/types';

export async function removeGenerationResult(
  db: StudioDb,
  input: { videoId: string; resultId: string },
): Promise<RecordTreeRemoval & { resultId: string; jobRemoved: boolean }> {
  let jobRemoved = false;
  const paths = db.transaction(() => {
    const result = db.get<GenerationResult>('result', input.resultId)?.data;
    assert(result, 'NOT_FOUND', '这个版本不存在或已删除。');
    assert(result.videoId === input.videoId, 'VIDEO_MISMATCH', '版本不属于当前视频。');
    const job = db.require<Job>('job', result.jobId);
    assert(!isJobFollowUpActive(job), 'BUSY', '这个版本的生成任务还在进行，等任务结束后再删除。');
    const adopted = db
      .list<Segment>('segment', input.videoId)
      .some(
        (segment) =>
          segment.adoptedResultId === result.id || segment.adoptedSelection?.resultId === result.id,
      );
    assert(!adopted, 'RESULT_ADOPTED', '已采用的版本不能删除。');

    const editSources = db
      .list<EditSource>('edit_source', input.videoId)
      .filter((source) => source.resultId === result.id);
    const editSourceIds = new Set(editSources.map((source) => source.id));
    const onTimeline = db
      .list<EditDocument>('edit', input.videoId)
      .some((doc) => doc.clips.some((clip) => editSourceIds.has(clip.sourceId)));
    assert(
      !onTimeline,
      'RESULT_IN_USE',
      '成片剪辑的时间轴上正在使用这个版本，先在剪辑里替换或删除这些片段再删除。',
    );
    assert(
      !db.mentioned(result.id, result.id, ['job', 'edit_source', ...DERIVED_KINDS]),
      'RESULT_IN_USE',
      '这个版本还被其他内容引用（例如接续生成、成片合成或由它生成的素材），不能删除。',
    );

    // 同一次生成里的其他结果保留，只从任务的结果列表里去掉这一个；没有其他结果时整个任务删除。
    const others = db
      .list<GenerationResult>('result', job.id)
      .filter((item) => item.id !== result.id);
    let owned = db.subtree(result.id);
    if (others.length) {
      db.put(
        'job',
        job.id,
        { ...job, resultIds: (job.resultIds ?? []).filter((id) => id !== result.id) },
        job.revision,
      );
    } else {
      owned = db.subtree(job.id);
      jobRemoved = true;
    }
    owned = [...owned, ...editSources.flatMap((source) => db.subtree(source.id))];
    return removeRecordsAndOrphans(db, owned, '这个版本的生成任务还在进行，等任务结束后再删除。');
  });
  return { resultId: input.resultId, jobRemoved, ...(await unlinkFiles(paths)) };
}
