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
  type AssetResolution,
} from '../../shared/asset-extraction';

export const extractedAssetsSchema = z
  .array(
    z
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
      .transform(normalizeAssetContent),
  )
  .max(100);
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
  const rows = extractedAssetsSchema.parse(content),
    choices = resolutionSchema.parse(resolutions),
    assets = db.list<Asset>('asset', video.projectId);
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
  for (const [rowIndex, row] of rows.entries()) {
    const candidates = extractionCandidates(row, assets, video.id),
      choice = choices.find((c) => c.rowIndex === rowIndex);
    if (!candidates.length) {
      assert(!choice, 'ASSET_CONFLICT_CHANGED', '同名资产已变化，请重新核对。');
      db.put(
        'asset',
        randomUUID(),
        { ...row, projectId: video.projectId, videoId: video.id },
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
    if (!isEpisodeAsset(target, video.id)) {
      // Reuse a fixed image in this episode; never edit a shared asset implicitly.
      const versionId =
        target.adoptedVersionId ?? db.list<AssetVersion>('asset_version', target.id).at(-1)?.id;
      if (versionId)
        assert(
          db.require<AssetVersion>('asset_version', versionId).assetId === target.id ||
            versionId === target.sourceAssetVersionId,
          'INVALID_SOURCE',
        );
      asset = db.put(
        'asset',
        randomUUID(),
        {
          projectId: video.projectId,
          videoId: video.id,
          type: target.type,
          name: row.name,
          ...assetSummaryFields(target.type, assetSummary(target)),
          prompt: target.prompt,
          design: target.design,
          templateSelections: target.templateSelections,
          promptFormat: target.promptFormat,
          promptDesignRevision: target.promptDesignRevision,
          sourceAssetVersionId: versionId,
          adoptedVersionId: versionId,
        },
        0,
        video.projectId,
      ).data;
    }
    if (choice.action === 'skip') continue;
    asset = db.put(
      'asset',
      asset.id,
      {
        ...asset,
        ...assetSummaryFields(asset.type, assetSummary(row)),
        prompt: row.prompt,
        promptFormat: 'legacy-body' as const,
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
