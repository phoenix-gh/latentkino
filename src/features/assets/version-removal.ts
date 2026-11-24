/**
 * 彻底删除一条素材历史图片版本：移除版本记录及删除后不再被任何记录引用的图片文件（数据库与磁盘）。
 *
 * 不能删除的情况：
 * - 素材当前已采纳的版本（需先采纳其他版本）；
 * - 复用自其他素材的版本（不属于当前素材）；
 * - 来源生成任务仍在进行中；
 * - 仍被其他素材、分镜或记录引用的版本。
 */
import { assert, type Asset, type AssetVersion, type Job } from '../../shared/domain';
import { isLibraryImageType } from '../../shared/asset-content';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import type { StudioDb } from '../../storage/database';
import {
  DERIVED_KINDS,
  removeRecordsAndOrphans,
  unlinkFiles,
  type RecordTreeRemoval,
} from '../projects/project-removal';

export async function removeAssetVersion(
  db: StudioDb,
  input: { assetId: string; versionId: string },
): Promise<RecordTreeRemoval & { assetId: string; versionId: string }> {
  const paths = db.transaction(() => {
    const asset = db.require<Asset>('asset', input.assetId);
    assert(
      !asset.deletedAt && isLibraryImageType(asset.type),
      'INVALID_ASSET',
      '找不到该素材或素材已删除。',
    );
    const version = db.get<AssetVersion>('asset_version', input.versionId)?.data;
    assert(version, 'NOT_FOUND', '这个历史版本不存在或已删除。');
    assert(
      version.projectId === asset.projectId && version.assetId === asset.id,
      'INVALID_SOURCE',
      '只能删除属于当前素材的历史版本。',
    );
    assert(
      asset.adoptedVersionId !== version.id,
      'VERSION_ADOPTED',
      '已采纳的版本不能删除，请先采纳其他版本。',
    );
    if (version.sourceJobId) {
      const job = db.get<Job>('job', version.sourceJobId)?.data;
      assert(
        !job || !isJobFollowUpActive(job),
        'BUSY',
        '这个版本的生成任务还在进行，等任务结束后再删除。',
      );
    }
    assert(
      !db.mentioned(version.id, version.id, ['job', ...DERIVED_KINDS]),
      'VERSION_IN_USE',
      '这个版本正被其他素材或分镜引用，不能删除。',
    );
    const owned = db.subtree(version.id);
    return removeRecordsAndOrphans(db, owned, '这个版本的生成任务还在进行，等任务结束后再删除。');
  });
  return { assetId: input.assetId, versionId: input.versionId, ...(await unlinkFiles(paths)) };
}
