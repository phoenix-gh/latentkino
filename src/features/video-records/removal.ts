/** 删除一整条工具制作记录；共享媒体按引用保留，磁盘清理复用项目删除规则。 */
import type { StudioDb } from '../../storage/database';
import { assert, VIDEO_RECORD_KIND, type Job, type MediaFile } from '../../shared/domain';
import { removeRecordsAndOrphans, unlinkFiles } from '../projects/project-removal';

export async function removeVideoRecord(
  db: StudioDb,
  input: { recordId: string; expectedRevision: number },
) {
  const paths = db.transaction(() => {
    const record = db.get(VIDEO_RECORD_KIND, input.recordId);
    assert(record, 'NOT_FOUND', '制作记录不存在或已删除。');
    assert(
      record.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '制作记录已更新，请重新打开列表后再删除。',
    );
    const jobs = db
      .listProjection<Pick<Job, 'id'> & { recordId: string }>('job', {
        id: 'id',
        recordId: 'snapshot.tool.input.archiveId',
      })
      .filter((job) => job.recordId === input.recordId);
    // 工具任务没有父制作记录，按快照身份收集；结果按 jobId 收集，连同其子记录一起清理。
    const owned = new Map(db.subtree(input.recordId).map((item) => [item.id, item]));
    for (const job of jobs) {
      for (const item of db.subtree(job.id, { field: 'jobId' })) owned.set(item.id, item);
    }
    const folderId = `h3-video:${input.recordId}`;
    for (const item of db.subtree(folderId)) owned.set(item.id, item);
    // 导入后又从草稿移除的文件仍属于本制作；只加入回收候选，不直接删除 file 记录。
    const fileIds = db
      .listProjection<Pick<MediaFile, 'id'> & { productionId: string; tool: string }>('file', {
        id: 'id',
        productionId: 'owner.productionId',
        tool: 'owner.tool',
      })
      .filter((file) => file.productionId === input.recordId && file.tool === 'h3-video')
      .map((file) => file.id);
    const root = owned.get(input.recordId)!;
    owned.set(input.recordId, {
      ...root,
      data: JSON.stringify({ record: JSON.parse(root.data), fileIds }),
    });
    return removeRecordsAndOrphans(
      db,
      [...owned.values()],
      '该制作仍有任务进行中，请等待完成或在任务栏取消后再删除。',
    );
  });
  return { recordId: input.recordId, ...(await unlinkFiles(paths)) };
}
