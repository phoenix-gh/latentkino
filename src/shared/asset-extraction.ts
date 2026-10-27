import { isEpisodeAsset } from './asset-scope';
import type { Asset } from './domain';

export type ExtractedAsset = {
  name: string;
  type: 'character' | 'scene' | 'prop';
  brief?: string;
  description?: string;
  prompt: string;
};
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
export function extractionCandidates(row: ExtractedAsset, assets: Asset[], videoId: string) {
  const matches = assets.filter(
    (a) =>
      !a.deletedAt &&
      (!a.videoId || a.videoId === videoId) &&
      extractedAssetKey(a) === extractedAssetKey(row),
  );
  const local = matches.filter((a) => isEpisodeAsset(a, videoId));
  return local.length ? local : matches;
}
