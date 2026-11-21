/** 删除工具图片、视频历史及其独占的生成文件；用户输入素材不属于生成结果，始终保留。 */
import type { StudioDb } from '../../storage/database';
import { assert, type GenerationResult, type Job } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { DERIVED_KINDS, removeRecordsAndOrphans, unlinkFiles } from '../projects/project-removal';

export async function removeToolHistory(db: StudioDb, input: { jobId: string }) {
  const paths = db.transaction(() => {
    const job = db.require<Job>('job', input.jobId);
    assert(
      job.snapshot.tool?.kind === 'h3-video' || job.snapshot.tool?.kind === 'h3-image',
      'INVALID_TOOL_JOB',
      '只能删除图片或视频工具的历史记录。',
    );
    assert(!isJobFollowUpActive(job), 'BUSY', '任务仍在进行，请等待任务结束后再删除。');
    const results = db.list<GenerationResult>('result', job.id);
    const owned = db.subtree(job.id);
    // 临时移除所属记录后检查外部引用；任何校验失败都会回滚整个事务。
    db.removeAll(owned.map((record) => record.id));
    // 文件路径与目录映射使用任务 ID 归档，并不代表有其他内容依赖这个任务。
    const ignoredJobKinds = [...DERIVED_KINDS, 'media_folder', 'file'];
    for (const id of [job.id, ...results.flatMap((result) => [result.id, result.fileId])])
      assert(
        !db.mentioned(id, id, id === job.id ? ignoredJobKinds : DERIVED_KINDS),
        'RESULT_IN_USE',
        '这个生成结果仍被其他内容使用，请先解除使用后再删除。',
      );
    // 只让输出文件进入清理候选，不能因删除输入快照而回收用户选择的参考素材。
    const outputRecords = owned.map((record) => {
      const result = results.find((item) => item.id === record.id);
      return {
        ...record,
        data: JSON.stringify(
          result ? { fileId: result.fileId, thumbnailId: result.thumbnailId } : {},
        ),
      };
    });
    return removeRecordsAndOrphans(db, outputRecords, '任务仍在进行，请稍后删除。');
  });
  return { jobId: input.jobId, ...(await unlinkFiles(paths)) };
}
