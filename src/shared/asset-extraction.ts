import { isDesignAsset } from './asset-content';
import { isEpisodeAsset } from './asset-scope';
import type { Asset } from './domain';

export type ExtractedAsset = {
  name: string;
  type: 'character' | 'scene' | 'prop';
  brief?: string;
  description?: string;
  prompt: string;
};
/**
 * 选用已有素材：共享库素材确认时关联到本集，本集已有素材确认时原样沿用；都不改写设定。
 * 字段名沿用 sharedAssetId 以兼容已保存的清单，值也可以是本集素材的 id。
 */
export type SharedAssetPick = {
  sharedAssetId: string;
  name: string;
  type: 'character' | 'scene' | 'prop';
};
export type ExtractionRow = ExtractedAsset | SharedAssetPick;
export type AssetConflictAction = 'skip' | 'overwrite' | 'new_version';
export type AssetResolution = {
  rowIndex: number;
  assetId: string;
  expectedRevision: number;
  action: AssetConflictAction;
};
export const normalizedAssetName = (name: string) =>
  name.normalize('NFKC').trim().toLocaleLowerCase('en-US');
export const extractedAssetKey = (a: Pick<Asset, 'name' | 'type'>) =>
  `${a.type}:${normalizedAssetName(a.name)}`;
export function isSharedPick(row: unknown): row is SharedAssetPick {
  return (
    !!row &&
    typeof row === 'object' &&
    typeof (row as SharedAssetPick).sharedAssetId === 'string' &&
    !!(row as SharedAssetPick).sharedAssetId
  );
}
export function extractionCandidates(
  row: Pick<Asset, 'name' | 'type'>,
  assets: Asset[],
  videoId: string,
) {
  const matches = assets.filter(
    (a) =>
      !a.deletedAt &&
      (!a.videoId || a.videoId === videoId) &&
      extractedAssetKey(a) === extractedAssetKey(row),
  );
  const local = matches.filter((a) => isEpisodeAsset(a, videoId));
  return local.length ? local : matches;
}

/** 可被本集选用的共享素材：项目共享库中、不属于本集的角色、场景和道具。 */
export function pickableSharedAssets(assets: Asset[], videoId: string) {
  return assets.filter(
    (asset) =>
      !asset.deletedAt && !asset.videoId && isDesignAsset(asset) && !isEpisodeAsset(asset, videoId),
  );
}

/** 本集已有、可在重新提取时原样沿用的角色、场景和道具。 */
export function reusableEpisodeAssets(assets: Asset[], videoId: string) {
  return assets.filter(
    (asset) => !asset.deletedAt && isDesignAsset(asset) && isEpisodeAsset(asset, videoId),
  );
}

/** 本集是否已经关联过这个共享素材：已有引用它图片的本集副本，或本集已有同类同名素材。 */
export function isSharedAssetLinked(
  shared: Asset,
  assets: Asset[],
  versionOwners: Map<string, string>,
  videoId: string,
) {
  return assets.some(
    (asset) =>
      !asset.deletedAt &&
      asset.videoId === videoId &&
      ((!!asset.sourceAssetVersionId &&
        versionOwners.get(asset.sourceAssetVersionId) === shared.id) ||
        extractedAssetKey(asset) === extractedAssetKey(shared)),
  );
}

const pickOf = (asset: Asset): SharedAssetPick => ({
  sharedAssetId: asset.id,
  name: asset.name,
  type: asset.type as SharedAssetPick['type'],
});

/**
 * 整理模型返回的素材清单，让本集要用的已有素材都以“选用”条目出现，避免重新提取时被改名重写：
 * - sharedAssetId 指向共享素材或本集素材时按其名称和类型记录；无效时去掉 id，按普通条目处理；
 * - 共享素材在本集已有同类同名副本时，改为沿用本集副本，同一名称只保留一条；
 * - 与共享素材同类同名、本集又没有同名素材的新写条目，改为选用该共享素材；
 *   与本集素材同名的新写条目保留，确认时由用户选择放弃、覆盖或作为新版本；
 * - 剧本提到名称但清单里没有的已有素材补在末尾（名称至少两个字，避免误匹配）。
 * 非数组内容原样返回，留给用户手动修正。
 */
export function resolveSharedPicks(
  content: unknown,
  assets: Asset[],
  videoId: string,
  script: string,
): unknown {
  if (!Array.isArray(content)) return content;
  const shared = pickableSharedAssets(assets, videoId);
  const episode = reusableEpisodeAssets(assets, videoId);
  const pickable = new Map([...shared, ...episode].map((asset) => [asset.id, asset]));
  // 共享素材在本集已有同名副本时沿用副本，确认时就不会再关联出第二份。
  const preferEpisode = (asset: Asset) =>
    episode.find((candidate) => extractedAssetKey(candidate) === extractedAssetKey(asset)) ?? asset;
  const pickedKeys = new Set<string>();
  const rows: unknown[] = [];
  for (const row of content) {
    if (!row || typeof row !== 'object') {
      rows.push(row);
      continue;
    }
    const { sharedAssetId, ...rest } = row as Partial<SharedAssetPick> & Record<string, unknown>;
    const byId = typeof sharedAssetId === 'string' ? pickable.get(sharedAssetId) : undefined;
    const candidates =
      byId || typeof rest.name !== 'string'
        ? []
        : extractionCandidates(rest as Pick<Asset, 'name' | 'type'>, assets, videoId);
    const byName =
      candidates.length === 1 &&
      !isEpisodeAsset(candidates[0], videoId) &&
      pickable.has(candidates[0].id)
        ? candidates[0]
        : undefined;
    const found = byId ?? byName;
    if (!found) {
      rows.push(rest);
      continue;
    }
    const target = preferEpisode(found);
    if (pickedKeys.has(extractedAssetKey(target))) continue;
    pickedKeys.add(extractedAssetKey(target));
    rows.push(pickOf(target));
  }
  const listedKeys = new Set(
    rows.flatMap((row) =>
      row && typeof row === 'object' && typeof (row as Asset).name === 'string'
        ? [extractedAssetKey(row as Asset)]
        : [],
    ),
  );
  for (const asset of [...episode, ...shared]) {
    const mentioned = asset.name.trim().length >= 2 && script.includes(asset.name.trim());
    if (!mentioned || listedKeys.has(extractedAssetKey(asset))) continue;
    listedKeys.add(extractedAssetKey(asset));
    rows.push(pickOf(asset));
  }
  return rows;
}
