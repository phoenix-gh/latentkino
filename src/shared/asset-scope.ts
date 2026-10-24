import type { Asset } from './domain';

/** Promotion preserves membership in the episode that created the asset. */
export function isEpisodeAsset(asset: Asset, videoId: string) {
  return asset.videoId === videoId || (!asset.videoId && asset.originVideoId === videoId);
}
