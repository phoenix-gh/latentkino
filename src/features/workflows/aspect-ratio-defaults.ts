import type { Mapping } from '../../shared/domain';

type AspectRatioValue = NonNullable<Mapping['aspectRatioValues']>[number];

/**
 * 默认表取自用户的「MiniMax H3 Base 8steps lora」配置快照。
 * 这些文本是该工作流节点接收的值，并非所有节点通用；编辑器仍允许逐项调整。
 */
export const DEFAULT_ASPECT_RATIO_VALUES: readonly Readonly<AspectRatioValue>[] = [
  { ratio: '1:1', value: '1:1 (Square)' },
  { ratio: '2:3', value: '2:3 (Portrait Photo)' },
  { ratio: '3:2', value: '3:2 (Photo)' },
  { ratio: '3:4', value: '3:4 (Portrait Standard)' },
  { ratio: '4:3', value: '4:3 (Standard)' },
  { ratio: '9:16', value: '9:16 (Portrait Widescreen)' },
  { ratio: '16:9', value: '16:9 (Widescreen)' },
  { ratio: '21:9', value: '21:9 (Ultrawide)' },
];

/** 只补缺少的比例；既有值和顺序保留，返回独立副本以免编辑影响原草稿或默认表。 */
export function withDefaultAspectRatioValues(
  existing: NonNullable<Mapping['aspectRatioValues']>,
): NonNullable<Mapping['aspectRatioValues']> {
  const existingRatios = new Set(existing.map((row) => row.ratio));
  const missingRows = DEFAULT_ASPECT_RATIO_VALUES.filter((row) => !existingRatios.has(row.ratio));
  return [...existing, ...missingRows].map((row) => ({ ...row }));
}
