/**
 * 参考图的参考方式，对应 MiniMax H3 retention_analysis 的保留等级：
 * 完整保留、部分保留、弱参考，各带一句保留说明。设置挂在分镜段上，按参考素材的版本 id 记录；
 * 没设置或说明为空时，按素材类型给默认说明。界面和服务端共用。
 */
export const RETENTION_LEVELS = [
  'fully_preserved',
  'partially_preserved',
  'weak_reference',
] as const;

export type RetentionLevel = (typeof RETENTION_LEVELS)[number];

export const RETENTION_LABELS: Record<RetentionLevel, string> = {
  fully_preserved: '完整保留',
  partially_preserved: '部分保留',
  weak_reference: '弱参考',
};

export interface ReferenceRetention {
  level: RetentionLevel;
  /** 保留什么、不保留什么；为空时用默认说明。 */
  note?: string;
}

/** 按保留等级和素材类型的默认说明；场景不沿用参考图的机位和构图，镜头按各 Shot 的描述。 */
const DEFAULT_NOTES: Record<RetentionLevel, Record<string, string> & { default: string }> = {
  fully_preserved: {
    scene: '保留参考图中的环境、地貌、材质和光线；机位、构图和景别按各镜头的描述。',
    prop: '保留参考图中的形状、配色和细节。',
    default: '保留参考图中的外形、配色和标志性特征。',
  },
  partially_preserved: {
    scene:
      '保留参考图中环境的主要布局和材质，光线、天气等按镜头描述改变；机位、构图和景别按各镜头的描述。',
    default: '保留参考图中的主要外形特征，其余按镜头描述改变。',
  },
  weak_reference: {
    scene: '只参考环境的地貌、色调和氛围，不沿用参考图的机位、构图和景别。',
    default: '只参考大致的风格、类别和氛围，不照搬参考图的细节。',
  },
};

export function defaultRetentionNote(level: RetentionLevel, assetType: string): string {
  return DEFAULT_NOTES[level][assetType] ?? DEFAULT_NOTES[level].default;
}

/** 实际使用的参考方式：没设置时完整保留，说明为空时用默认说明。 */
export function resolveReferenceRetention(
  setting: ReferenceRetention | undefined,
  assetType: string,
): Required<ReferenceRetention> {
  const level = setting?.level ?? 'fully_preserved';
  return { level, note: setting?.note?.trim() || defaultRetentionNote(level, assetType) };
}
