/**
 * 彻底删除项目或视频：根记录、挂在它下面的全部记录（视频、分段、素材、任务、结果、剪辑等），
 * 只服务于这些记录的派生缓存（缩略图、胶片条、帧索引、截帧选择、尾帧素材），
 * 以及删除后不再被任何记录引用的媒体文件（数据库记录与磁盘文件）。
 *
 * 其他项目、其他视频、项目素材或全局设置仍在使用的文件保留，它们的派生缓存也保留。
 * 先在一个事务里删记录，再逐个删磁盘文件；磁盘文件删除失败（例如正被预览占用）
 * 不回滚记录，失败的路径返回给调用方。
 */
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assert, type MediaFile } from '../../shared/domain';
import { ACTIVE_ASSET_STATUSES, isJobFollowUpActive } from '../../shared/asset-job-state';
import type { StudioDb } from '../../storage/database';

/** 不挂父记录、以源文件或素材 id 命名的派生缓存；源被删除后这些记录也没有用处。 */
export const DERIVED_KINDS = [
  'thumbnail',
  'filmstrip',
  'frame_index',
  'selected_frame',
  'tail_frame_asset',
  'preview',
  'waveform',
];

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export type RecordTreeRemoval = {
  removedFiles: number;
  failedFiles: string[];
};

/** 记录是否代表一个仍在进行的生成、导出任务。 */
function isActiveWork(record: { kind: string; data: string }): boolean {
  if (!['job', 'image_creation', 'composition', 'edit_output'].includes(record.kind)) return false;
  const value = JSON.parse(record.data);
  if (record.kind === 'edit_output') return value.status === 'running';
  if (record.kind === 'composition') return ACTIVE_ASSET_STATUSES.includes(value.status);
  return isJobFollowUpActive(value);
}

function uuidsIn(text: string): string[] {
  return (text.match(UUID_PATTERN) ?? []).map((id) => id.toLowerCase());
}

/**
 * 在调用方的事务里删除记录树，返回需要删除的磁盘文件路径。
 * owner 指定「不挂在根下、但用这个字段指向根」的记录也算在树里，见 StudioDb.subtree。
 */
function removeTreeRecords(
  db: StudioDb,
  input: { rootId: string; owner?: { field: string; kind?: string }; busyMessage: string },
): string[] {
  return removeRecordsAndOrphans(db, db.subtree(input.rootId, input.owner), input.busyMessage);
}

/**
 * 在调用方的事务里删除给定的记录，连同因此不再被引用的媒体文件记录和派生缓存，
 * 返回需要删除的磁盘文件路径。删除单个生成版本也用它（见 history/result-removal.ts）。
 */
export function removeRecordsAndOrphans(
  db: StudioDb,
  owned: { kind: string; id: string; data: string }[],
  busyMessage: string,
): string[] {
  assert(!owned.some(isActiveWork), 'BUSY', busyMessage);
  db.removeAll(owned.map((record) => record.id));

  // 已经不存在的 id：被删的记录和孤立的文件。派生缓存只要提到其中之一就失去意义。
  const gone = owned.map((record) => record.id.toLowerCase());
  // 可能变成孤立文件的 id：被删记录里出现过的全部 uuid。
  return removeOrphanedFiles(
    db,
    owned.flatMap((record) => uuidsIn(record.data)),
    gone,
  );
}

/** 草稿或文档替换引用时，只检查刚刚释放的文件，保留仍被其他记录使用的文件。 */
export function removeOrphanedFiles(
  db: StudioDb,
  fileIds: Iterable<string>,
  removedIds: string[] = [],
): string[] {
  const gone = new Set(removedIds);
  const candidates = new Set(fileIds);
  if (!candidates.size && !gone.size) return [];
  const orphanFiles: MediaFile[] = [];
  let changed = true;
  // 删除派生缓存后，缓存自己的文件（如缩略图）又可能变成孤立文件，反复处理直到没有变化。
  while (changed) {
    changed = false;
    for (const id of candidates) {
      const file = db.get<MediaFile>('file', id)?.data;
      if (!file || db.mentioned(id, id, DERIVED_KINDS)) continue;
      db.removeAll([file.id]);
      orphanFiles.push(file);
      gone.add(id);
      candidates.delete(id);
      changed = true;
    }
    if (!gone.size) break;
    for (const kind of DERIVED_KINDS) {
      for (const record of db.list<{ id: string }>(kind)) {
        const text = JSON.stringify(record);
        if (!uuidsIn(text).some((id) => gone.has(id))) continue;
        db.removeAll([record.id]);
        for (const id of uuidsIn(text)) if (!gone.has(id)) candidates.add(id);
        changed = true;
      }
    }
  }
  return orphanFiles.map((file) => resolve(file.root, file.relativePath));
}

/** 删除磁盘文件；文件已不存在不算失败。 */
export async function unlinkFiles(paths: string[]): Promise<RecordTreeRemoval> {
  const failedFiles: string[] = [];
  for (const path of paths) {
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') failedFiles.push(path);
    });
  }
  return { removedFiles: paths.length - failedFiles.length, failedFiles };
}

export async function removeProject(
  db: StudioDb,
  input: { projectId: string; expectedRevision: number },
): Promise<RecordTreeRemoval & { projectId: string }> {
  const paths = db.transaction(() => {
    const project = db.get('project', input.projectId);
    assert(project, 'NOT_FOUND', '项目不存在或已删除。');
    assert(
      project.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '项目已更新，请刷新后再删除。',
    );
    const removed = removeTreeRecords(db, {
      rootId: input.projectId,
      owner: { field: 'projectId' },
      busyMessage: '项目仍有生成或导出任务，请等待任务结束后再删除。',
    });
    const lastOpened = db.get<{ projectId: string }>('preference', 'last-opened-project');
    if (lastOpened?.data.projectId === input.projectId)
      db.remove('preference', 'last-opened-project');
    return removed;
  });
  return { projectId: input.projectId, ...(await unlinkFiles(paths)) };
}

/**
 * 删除视频：视频下的分段、分镜、任务、结果、剪辑等记录和只属于它的文件。
 * 视频专属素材（videoId 指向本视频）一起删除；共享素材不在视频的记录树里，
 * 被采用成共享素材版本的生成文件仍被素材引用，因此保留。
 * 调用方负责校验版本号和视频自身的状态。
 */
export async function removeVideoTree(
  db: StudioDb,
  videoId: string,
  validate: () => void,
): Promise<RecordTreeRemoval & { videoId: string }> {
  const paths = db.transaction(() => {
    validate();
    return removeTreeRecords(db, {
      rootId: videoId,
      // 视频专属素材挂在项目下，用 videoId 指向视频；共享素材没有 videoId，不受影响。
      owner: { field: 'videoId', kind: 'asset' },
      busyMessage: '视频仍有生成或导出任务，请等待任务结束后再删除。',
    });
  });
  return { videoId, ...(await unlinkFiles(paths)) };
}
