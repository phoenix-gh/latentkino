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

/** 允许配置默认参考方式与说明的素材类型（角色、场景、道具）。 */
export const REFERENCE_RETENTION_ASSET_TYPES = ['character', 'scene', 'prop'] as const;

export function supportsDefaultReferenceRetention(assetType: string): boolean {
  return (REFERENCE_RETENTION_ASSET_TYPES as readonly string[]).includes(assetType);
}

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

/** 规范化参考方式：去除多余空白，与系统默认（完整保留+默认说明）一致时返回 undefined。 */
export function normalizeReferenceRetention(
  setting: ReferenceRetention | undefined,
  assetType: string,
): ReferenceRetention | undefined {
  if (!setting) return undefined;
  const trimmed = setting.note?.trim() ?? '';
  const customNote = trimmed && trimmed !== defaultRetentionNote(setting.level, assetType);
  if (setting.level === 'fully_preserved' && !customNote) return undefined;
  return customNote ? { level: setting.level, note: trimmed } : { level: setting.level };
}

/**
 * 实际使用的参考方式：
 * 优先级为「分镜单独设置 > 素材默认设置 > 系统默认（完整保留 + 按素材类型默认说明）」。
 */
export function resolveReferenceRetention(
  setting: ReferenceRetention | undefined,
  assetType: string,
  assetDefault?: ReferenceRetention,
): Required<ReferenceRetention> {
  if (setting) {
    const trimmed = setting.note?.trim();
    const inheritedNote =
      !trimmed && assetDefault?.level === setting.level ? assetDefault.note?.trim() : undefined;
    return {
      level: setting.level,
      note: trimmed || inheritedNote || defaultRetentionNote(setting.level, assetType),
    };
  }
  const level = assetDefault?.level ?? 'fully_preserved';
  return {
    level,
    note: assetDefault?.note?.trim() || defaultRetentionNote(level, assetType),
  };
}
