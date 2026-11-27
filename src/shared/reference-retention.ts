/**
 * 参考图的参考方式，对应 MiniMax H3 retention_analysis 的保留等级：
 * 完整保留、部分保留、弱参考，各带一句保留说明。
 *
 * 系统按素材类型直接提供符合实际的默认参考方式与范围，而不是全部统一为完整保留：
 * - 角色 / 道具：默认完整保留（固定外观与核心细节，不照搬参考图背景、站姿或固定视角）；
 * - 场景：默认部分保留（保留环境布局、陈设与材质，允许各镜头自由调度机位、景别与光影）；
 * - 其他：默认弱参考（只参考风格、色调、光影或氛围，不照搬主体与构图）。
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

/** 允许配置默认参考方式与说明的图片素材类型（角色、场景、道具、其他）。 */
export const REFERENCE_RETENTION_ASSET_TYPES = ['character', 'scene', 'prop', 'other'] as const;

export function supportsDefaultReferenceRetention(assetType: string): boolean {
  return (REFERENCE_RETENTION_ASSET_TYPES as readonly string[]).includes(assetType);
}

export interface ReferenceRetention {
  level: RetentionLevel;
  /** 保留什么、不保留什么；为空时用默认说明。 */
  note?: string;
}

/** 按素材类型的系统默认参考等级，未列出的类型（如镜头画面、工具箱图片）默认完整保留。 */
const DEFAULT_LEVELS: Record<string, RetentionLevel> = {
  character: 'fully_preserved',
  prop: 'fully_preserved',
  scene: 'partially_preserved',
  other: 'weak_reference',
};

export function defaultRetentionLevel(assetType: string): RetentionLevel {
  return DEFAULT_LEVELS[assetType] ?? 'fully_preserved';
}

/** 按保留等级和素材类型的默认参考范围说明；明确写清保留什么、不沿用什么。 */
const DEFAULT_NOTES: Record<RetentionLevel, Record<string, string> & { default: string }> = {
  fully_preserved: {
    character:
      '保留角色的外貌、体型、配色、服装和标志性特征；姿态、表情、动作和受光按镜头描述变化，不照搬参考图的站姿和背景。',
    scene: '保留参考图中的环境、地貌、材质和光线；机位、构图和景别按各镜头的描述。',
    prop: '保留道具的形状、材质、配色和关键细节；角度、比例、摆放位置和受光融入镜头画面，不照搬参考图背景。',
    other: '保留参考图中的核心视觉元素、材质和配色；构图和动态按镜头描述展开。',
    default: '保留参考图中的外形、配色和标志性特征。',
  },
  partially_preserved: {
    character:
      '保留角色的核心面容、体型和辨识特征，服装、配饰或造型细节按镜头描述变化；不照搬参考图的站姿和背景。',
    scene:
      '保留参考图中环境的主要空间布局、建筑陈设和材质风格；机位、构图、景别、光影和天气按各镜头描述变化。',
    prop: '保留道具的主体轮廓、类别与核心特征，颜色、新旧状态或局部细节按镜头描述变化。',
    other: '保留参考图中的部分视觉元素和氛围特征，其余构图与细节按镜头描述变化。',
    default: '保留参考图中的主要外形特征，其余按镜头描述改变。',
  },
  weak_reference: {
    character: '只参考角色的整体气质、年龄段或风格方向，不照搬参考图的具体五官与服装细节。',
    scene: '只参考环境的地貌、色调和氛围，不沿用参考图的机位、构图和景别。',
    prop: '只参考道具的大致类别、年代感与风格方向，不照搬参考图的细节。',
    other: '只参考画面的风格、色调、光影或氛围特征，不照搬参考图的主体、构图和细节。',
    default: '只参考大致的风格、类别和氛围，不照搬参考图的细节。',
  },
};

export function defaultRetentionNote(level: RetentionLevel, assetType: string): string {
  return DEFAULT_NOTES[level][assetType] ?? DEFAULT_NOTES[level].default;
}

/** 规范化参考方式：去除多余空白，与该素材类型的系统默认一致时返回 undefined。 */
export function normalizeReferenceRetention(
  setting: ReferenceRetention | undefined,
  assetType: string,
): ReferenceRetention | undefined {
  if (!setting) return undefined;
  const trimmed = setting.note?.trim() ?? '';
  const customNote = trimmed && trimmed !== defaultRetentionNote(setting.level, assetType);
  if (setting.level === defaultRetentionLevel(assetType) && !customNote) return undefined;
  return customNote ? { level: setting.level, note: trimmed } : { level: setting.level };
}

/**
 * 实际使用的参考方式：
 * 优先级为「分镜单独设置 > 素材默认设置 > 系统按素材类型定义的默认方式与范围」。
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
  const level = assetDefault?.level ?? defaultRetentionLevel(assetType);
  return {
    level,
    note: assetDefault?.note?.trim() || defaultRetentionNote(level, assetType),
  };
}
