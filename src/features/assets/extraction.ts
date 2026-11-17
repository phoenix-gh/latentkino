import {
  assetSummary,
  assetSummaryFields,
  normalizeAssetContent,
} from '../../shared/asset-content';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import { assert, type Asset, type AssetVersion, type Video } from '../../shared/domain';
import {
  extractedAssetKey,
  extractionCandidates,
  isSharedAssetLinked,
  type AssetResolution,
} from '../../shared/asset-extraction';

// 选用共享素材的条目只带引用，确认时关联到本集，不携带新的设定。
const sharedPickSchema = z.object({
  sharedAssetId: z.string().min(1),
  name: z.string().trim().min(1),
  type: z.enum(['character', 'scene', 'prop']),
});
const newAssetSchema = z
  .object({
    name: z.string().trim().min(1),
    type: z.enum(['character', 'scene', 'prop']),
    brief: z.string().optional(),
    description: z.string().optional(),
    prompt: z.string(),
  })
  .refine(
    (asset) =>
      typeof (asset.type === 'character'
        ? (asset.brief ?? asset.description)
        : asset.description) === 'string',
    '请填写角色 brief 或场景、道具 description。',
  )
  .transform(normalizeAssetContent);
export const extractedAssetsSchema = z.array(z.union([sharedPickSchema, newAssetSchema])).max(100);
const resolutionSchema = z.array(
  z.object({
    rowIndex: z.number().int().nonnegative(),
    assetId: z.string(),
    expectedRevision: z.number().int().positive(),
    action: z.enum(['skip', 'overwrite', 'new_version']),
  }),
);

/** Called within the authoring confirmation transaction; job creation only queues work. */
export function applyExtractedAssets(
  db: StudioDb,
  video: Video,
  content: unknown,
  resolutions: AssetResolution[] = [],
  generateAsset?: (assetId: string) => unknown,
) {
  const rows = extractedAssetsSchema.parse(content);
  const choices = resolutionSchema.parse(resolutions);
  const assets = db.list<Asset>('asset', video.projectId);
  assert(
    new Set(choices.map((c) => c.rowIndex)).size === choices.length,
    'INVALID_ASSET_RESOLUTION',
    '每个同名条目只能选择一种处理方式。',
  );
  assert(
    choices.every((c) => c.rowIndex < rows.length),
    'INVALID_ASSET_RESOLUTION',
  );
  const seen = new Set<string>();
  for (const row of rows) {
    const key = extractedAssetKey(row);
    assert(
      !seen.has(key),
      'DUPLICATE_ASSET_ROWS',
      `清单中「${row.name}」重复，请合并或移除重复条目后确认。`,
    );
    seen.add(key);
  }
  const versionOwners = new Map(
    db.list<AssetVersion>('asset_version').map((version) => [version.id, version.assetId]),
  );
  for (const [rowIndex, row] of rows.entries()) {
    if ('sharedAssetId' in row) {
      assert(
        !choices.some((c) => c.rowIndex === rowIndex),
        'INVALID_ASSET_RESOLUTION',
        '选用的共享素材不需要处理同名。',
      );
      const shared = assets.find((asset) => asset.id === row.sharedAssetId);
      assert(
        shared &&
          !shared.deletedAt &&
          shared.type === row.type &&
          (!shared.videoId || isEpisodeAsset(shared, video.id)),
        'ASSET_CONFLICT_CHANGED',
        `素材「${row.name}」已删除或已变化，请从清单移除后再确认。`,
      );
      // 沿用本集素材、已关联或本集已有同名素材时都不再创建副本。
      if (
        isEpisodeAsset(shared, video.id) ||
        isSharedAssetLinked(shared, assets, versionOwners, video.id)
      )
        continue;
      const copy = copySharedIntoEpisode(db, video, shared, shared.name);
      assets.push(copy);
      continue;
    }
    const candidates = extractionCandidates(row, assets, video.id);
    const choice = choices.find((candidate) => candidate.rowIndex === rowIndex);
    if (!candidates.length) {
      assert(!choice, 'ASSET_CONFLICT_CHANGED', '同名资产已变化，请重新核对。');
      // 提取结果是画面描述，不能作为完整提示词提交；出图时使用当前素材模板。
      db.put(
        'asset',
        randomUUID(),
        { ...row, design: row.prompt, prompt: '', projectId: video.projectId, videoId: video.id },
        0,
        video.projectId,
      );
      continue;
    }
    assert(choice, 'ASSET_CONFLICT', '存在同名资产，请选择放弃覆盖、覆盖或作为新版本。');
    const target = candidates.find((a) => a.id === choice.assetId);
    assert(target, 'ASSET_CONFLICT_CHANGED', '同名资产已变化，请重新核对。');
    assert(
      target.revision === choice.expectedRevision,
      'REVISION_CONFLICT',
      '同名资产已更新，请重新核对后提交。',
    );
    let asset = target;
    if (!isEpisodeAsset(target, video.id))
      asset = copySharedIntoEpisode(db, video, target, row.name);
    if (choice.action === 'skip') continue;
    asset = db.put(
      'asset',
      asset.id,
      {
        ...asset,
        ...assetSummaryFields(asset.type, assetSummary(row)),
        // 覆盖描述后清空此前的完整提示词，避免新版本继续使用旧设定。
        design: row.prompt,
        prompt: '',
        promptDesignRevision: undefined,
      },
      asset.revision,
    ).data;
    if (choice.action === 'new_version') {
      assert(generateAsset, 'GENERATION_UNAVAILABLE', '图片生成服务不可用，请重试。');
      generateAsset(asset.id);
    }
  }
}

/** 在本集建立共享素材的副本，固定引用它已采用（或最新）的图片；共享素材本身不改动。 */
function copySharedIntoEpisode(db: StudioDb, video: Video, target: Asset, name: string): Asset {
  const versionId =
    target.adoptedVersionId ?? db.list<AssetVersion>('asset_version', target.id).at(-1)?.id;
  if (versionId)
    assert(
      db.require<AssetVersion>('asset_version', versionId).assetId === target.id ||
        versionId === target.sourceAssetVersionId,
      'INVALID_SOURCE',
    );
  return db.put(
    'asset',
    randomUUID(),
    {
      projectId: video.projectId,
      videoId: video.id,
      type: target.type,
      name,
      ...assetSummaryFields(target.type, assetSummary(target)),
      prompt: target.prompt,
      design: target.design,
      templateSelections: target.templateSelections,
      promptDesignRevision: target.promptDesignRevision,
      sourceAssetVersionId: versionId,
      adoptedVersionId: versionId,
    },
    0,
    video.projectId,
  ).data as Asset;
}
