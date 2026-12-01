/**
 * 多平台发布规范与方案读写（单一真相来源）：
 * - 统一定义 YouTube、B 站、视频号、小红书、抖音 5 个平台的画幅、标题/简介字数限制与 AI 策划约束。
 * - 提供平台方案解析（兼容没有 platforms 字段的旧封面与旧 portrait 字段）和局部更新函数。
 */
import { COVER_ASPECT_FRAMES } from './frame';
import { coverPublishTexts, MAIN_PUBLISH_LANGUAGE } from './publish';
import { setCoverScene } from './scenes';
import type {
  CoverAspectRatio,
  CoverDesignStyle,
  CoverLayoutId,
  CoverPlatformId,
  CoverPlatformPlan,
  VideoCover,
} from './types';

export interface CoverPlatformTextLimit {
  min?: number;
  max: number;
  recommendedMax?: number;
  unit: string;
}

export interface CoverPlatformSpec {
  id: CoverPlatformId;
  label: string;
  defaultAspectRatio: CoverAspectRatio;
  aspectRatios: CoverAspectRatio[];
  defaultStyle: CoverDesignStyle;
  defaultLayout: CoverLayoutId;
  defaultLanguage: string;
  languageLabel: string;
  titleLabel: string;
  descriptionLabel: string;
  titleLimit: CoverPlatformTextLimit;
  descriptionLimit: CoverPlatformTextLimit;
  includeHashtags: boolean;
  hasDurationReservedZone: boolean;
  /** 交给 LLM 的平台排版与文案规范说明。 */
  promptGuide: string;
}

export const COVER_PLATFORM_IDS: CoverPlatformId[] = [
  'youtube',
  'bilibili',
  'wechat',
  'xiaohongshu',
  'douyin',
];

export const COVER_PLATFORMS: Record<CoverPlatformId, CoverPlatformSpec> = {
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    defaultAspectRatio: '16:9',
    aspectRatios: ['16:9'],
    defaultStyle: 'impact',
    defaultLayout: 'bottom',
    defaultLanguage: 'en',
    languageLabel: '英语（或系列目标语言）',
    titleLabel: '视频标题',
    descriptionLabel: '视频简介',
    titleLimit: { max: 100, recommendedMax: 60, unit: '字符' },
    descriptionLimit: { max: 5000, unit: '字符' },
    includeHashtags: false,
    hasDurationReservedZone: true,
    promptGuide:
      '16:9 横版缩略图，视觉冲击力强、角色表情夸张、右下角避开时长角标；封面大字 3–6 个英文词（或系列语言）抓情绪；发布标题不超过 100 字符（核心钩子放在前 60 字符内避免截断）；简介结构清晰，适合长内容与搜索发现。',
  },
  bilibili: {
    id: 'bilibili',
    label: 'B 站',
    defaultAspectRatio: '16:9',
    aspectRatios: ['16:9', '4:3'],
    defaultStyle: 'impact',
    defaultLayout: 'bottom',
    defaultLanguage: 'zh-Hans',
    languageLabel: '简体中文',
    titleLabel: '稿件标题',
    descriptionLabel: '视频简介',
    titleLimit: { max: 80, recommendedMax: 45, unit: '字' },
    descriptionLimit: { max: 2000, unit: '字' },
    includeHashtags: false,
    hasDurationReservedZone: true,
    promptGuide:
      '16:9 播放页封面并兼顾中间 4:3 列表页裁切安全区，右下角避开时长标签；中文大字清晰有梗/有悬念，重点信息靠中不贴左右边缘；标题不超过 80 字（建议 20–45 字，口语化有点击欲）；简介简洁交代看点与互动引导，不超过 2000 字。',
  },
  wechat: {
    id: 'wechat',
    label: '视频号',
    defaultAspectRatio: '3:4',
    aspectRatios: ['3:4'],
    defaultStyle: 'poster',
    defaultLayout: 'top',
    defaultLanguage: 'zh-Hans',
    languageLabel: '简体中文',
    titleLabel: '短标题',
    descriptionLabel: '视频描述',
    titleLimit: { min: 6, max: 16, recommendedMax: 14, unit: '字' },
    descriptionLimit: { max: 1000, unit: '字' },
    includeHashtags: true,
    hasDurationReservedZone: false,
    promptGuide:
      '原生 3:4 竖版电影海报风格（类似高质量动画剧集竖版海报）：上方 1/3 留出暗调或虚化干净背景放克制小品牌、右上半透明细边胶囊标签（如第几集/等级）、引题和超大无描边双色中文主标题，下方 2/3 完整摆下角色和核心道具；短标题必须严格控制在 6–16 字之间；视频描述前两行抓人，末尾附 3–5 个 #话题，总字数不超过 1000 字。',
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书',
    defaultAspectRatio: '3:4',
    aspectRatios: ['3:4'],
    defaultStyle: 'poster',
    defaultLayout: 'top',
    defaultLanguage: 'zh-Hans',
    languageLabel: '简体中文',
    titleLabel: '笔记标题',
    descriptionLabel: '笔记正文',
    titleLimit: { max: 20, recommendedMax: 18, unit: '字' },
    descriptionLimit: { max: 1000, unit: '字' },
    includeHashtags: true,
    hasDurationReservedZone: false,
    promptGuide:
      '3:4 竖版高审美封面（电影海报或清爽杂志风）：主体精致饱满、文字干净有呼吸感、主标题 4–10 字抓痛点或好奇心；笔记标题必须严格不超过 20 字（含标点与 emoji）；正文亲切自然、分段清晰，末尾带 4–6 个精准 #话题，不超过 1000 字。',
  },
  douyin: {
    id: 'douyin',
    label: '抖音',
    defaultAspectRatio: '3:4',
    aspectRatios: ['3:4', '9:16'],
    defaultStyle: 'poster',
    defaultLayout: 'top',
    defaultLanguage: 'zh-Hans',
    languageLabel: '简体中文',
    titleLabel: '作品标题',
    descriptionLabel: '作品描述',
    titleLimit: { max: 30, recommendedMax: 24, unit: '字' },
    descriptionLimit: { max: 1000, unit: '字' },
    includeHashtags: true,
    hasDurationReservedZone: false,
    promptGuide:
      '竖版强吸睛封面（3:4 或 9:16）：9:16 时底部 22% 与右侧需避开抖音字幕与互动按钮，标题优先放在中上部清晰区；主标题 4–10 字强冲突强反转；作品标题严格不超过 30 字；作品描述精炼有钩子并带 3–5 个 #话题，不超过 1000 字。',
  },
};

export interface PublishLimitStatus {
  length: number;
  min?: number;
  max: number;
  unit: string;
  state: 'ok' | 'short' | 'warn' | 'over';
  message?: string;
}

/** 按 Unicode 字符数统计发布文案长度，符合中文平台字数规则。 */
export function countPublishChars(text: string): number {
  return [...text.trim()].length;
}

/** 校验标题或简介是否符合当前平台字数限制，供输入框实时显示计数与提示。 */
export function checkPublishLimit(text: string, limit: CoverPlatformTextLimit): PublishLimitStatus {
  const length = countPublishChars(text);
  if (length > limit.max) {
    return {
      length,
      min: limit.min,
      max: limit.max,
      unit: limit.unit,
      state: 'over',
      message: `超出上限 ${length - limit.max} ${limit.unit}`,
    };
  }
  if (limit.min && length > 0 && length < limit.min) {
    return {
      length,
      min: limit.min,
      max: limit.max,
      unit: limit.unit,
      state: 'short',
      message: `建议不少于 ${limit.min} ${limit.unit}`,
    };
  }
  if (limit.recommendedMax && length > limit.recommendedMax) {
    return {
      length,
      min: limit.min,
      max: limit.max,
      unit: limit.unit,
      state: 'warn',
      message: `建议控制在 ${limit.recommendedMax} ${limit.unit}内避免截断`,
    };
  }
  return { length, min: limit.min, max: limit.max, unit: limit.unit, state: 'ok' };
}

/** 构造传给 LLM 的平台规范 JSON 摘要。 */
export function platformSpecJson(platform: CoverPlatformId, aspectRatio?: CoverAspectRatio) {
  const spec = COVER_PLATFORMS[platform];
  const ratio =
    aspectRatio && spec.aspectRatios.includes(aspectRatio) ? aspectRatio : spec.defaultAspectRatio;
  const frame = COVER_ASPECT_FRAMES[ratio];
  return JSON.stringify({
    platform: spec.id,
    platformName: spec.label,
    aspectRatio: ratio,
    width: frame.width,
    height: frame.height,
    defaultStyle: spec.defaultStyle,
    defaultLayout: spec.defaultLayout,
    language: spec.languageLabel,
    titleLabel: spec.titleLabel,
    titleLimit: spec.titleLimit,
    descriptionLabel: spec.descriptionLabel,
    descriptionLimit: spec.descriptionLimit,
    includeHashtags: spec.includeHashtags,
    hasDurationReservedZone: spec.hasDurationReservedZone,
    guide: spec.promptGuide,
  });
}

/**
 * 解析某个平台当前生效的方案：
 * - 已保存 cover.platforms[platform] 时直接返回；
 * - 未保存时仅对历史旧版数据做兼容回退：youtube 兼容旧主封面，wechat 在存在旧版 portrait 时兼容旧竖版封面；
 * - 其他尚未设计过的平台一律返回空内容，不把 YouTube 主封面、提示词或文案带过去。
 */
export function resolvePlatformPlan(
  cover: VideoCover,
  platform: CoverPlatformId,
): { plan: CoverPlatformPlan; initialized: boolean } {
  const stored = cover.platforms?.[platform];
  if (stored) {
    return { plan: stored, initialized: true };
  }
  const spec = COVER_PLATFORMS[platform];
  const texts = coverPublishTexts(cover);

  if (platform === 'wechat' && (cover.portrait || cover.portraitAssetId)) {
    const portrait = cover.portrait;
    const preferredText = texts[spec.defaultLanguage] ??
      texts[MAIN_PUBLISH_LANGUAGE] ?? { title: '', description: '' };
    return {
      initialized: false,
      plan: {
        aspectRatio: '3:4',
        style: 'poster',
        scene: portrait?.scene ?? '',
        scenesByLayout: portrait?.scenesByLayout,
        characterNames: portrait ? [...portrait.characterNames] : [],
        headline: portrait?.headline ?? { text: '', emphasis: [] },
        headlines: portrait?.headlines ?? [],
        layout: portrait?.layout ?? 'top',
        elements: portrait?.elements,
        overrides: portrait?.overrides,
        groups: portrait?.groups,
        scrim: portrait?.scrim,
        publishTitle: preferredText.title,
        publishDescription: preferredText.description,
        assetId: cover.portraitAssetId,
        backgroundVersionId: cover.portraitBackgroundVersionId,
      },
    };
  }

  if (platform === 'youtube') {
    const preferredText = texts[spec.defaultLanguage] ??
      texts[MAIN_PUBLISH_LANGUAGE] ??
      texts.en ?? { title: '', description: '' };
    return {
      initialized: false,
      plan: {
        aspectRatio: spec.defaultAspectRatio,
        style: spec.defaultStyle,
        scene: cover.scene,
        scenesByLayout: cover.scenesByLayout,
        characterNames: [...cover.characterNames],
        headline: cover.headline,
        headlines: cover.headlines,
        layout: cover.layout,
        elements: cover.elements,
        overrides: cover.overrides,
        groups: cover.groups,
        scrim: cover.scrim,
        publishTitle: preferredText.title,
        publishDescription: preferredText.description,
        assetId: cover.assetId,
        backgroundVersionId: cover.backgroundVersionId,
      },
    };
  }

  return {
    initialized: false,
    plan: {
      aspectRatio: spec.defaultAspectRatio,
      style: spec.defaultStyle,
      scene: '',
      characterNames: [],
      headline: { text: '', emphasis: [] },
      headlines: [],
      layout: spec.defaultLayout,
      publishTitle: '',
      publishDescription: '',
    },
  };
}

/** 把某个平台的方案投影为 VideoCover 结构，供现有元素解析、渲染和导出复用。 */
export function platformPlanAsCover(cover: VideoCover, plan: CoverPlatformPlan): VideoCover {
  return {
    ...cover,
    scene: plan.scene,
    scenesByLayout: plan.scenesByLayout,
    characterNames: plan.characterNames,
    headline: plan.headline,
    headlines: plan.headlines,
    layout: plan.layout,
    elements: plan.elements,
    overrides: plan.overrides,
    groups: plan.groups,
    scrim: plan.scrim,
  };
}

/** 把对某平台的编辑写回 VideoCover.platforms[platform]；youtube 同步回写顶层字段以兼容旧读取路径。 */
export function patchPlatformPlan(
  cover: VideoCover,
  platform: CoverPlatformId,
  patch: Partial<CoverPlatformPlan>,
): VideoCover {
  const { plan: current } = resolvePlatformPlan(cover, platform);
  const merged: CoverPlatformPlan = { ...current, ...patch };
  const withScene =
    patch.scene === undefined
      ? merged
      : {
          ...merged,
          ...setCoverScene(merged as unknown as VideoCover, patch.scene),
        };
  const nextPlan: CoverPlatformPlan = {
    aspectRatio: withScene.aspectRatio,
    style: withScene.style,
    scene: withScene.scene,
    scenesByLayout: withScene.scenesByLayout,
    characterNames: withScene.characterNames,
    referenceAssetVersionIds: withScene.referenceAssetVersionIds,
    referenceImages: withScene.referenceImages,
    presetId: withScene.presetId,
    imagePrompt: withScene.imagePrompt,
    userInstruction: withScene.userInstruction,
    posterTexts: withScene.posterTexts,
    visualStyle: withScene.visualStyle,
    useSampleReference: withScene.useSampleReference,
    headline: withScene.headline,
    headlines: withScene.headlines,
    layout: withScene.layout,
    elements: withScene.elements,
    overrides: withScene.overrides,
    groups: withScene.groups,
    scrim: withScene.scrim,
    publishTitle: withScene.publishTitle,
    publishDescription: withScene.publishDescription,
    assetId: withScene.assetId,
    backgroundVersionId: withScene.backgroundVersionId,
    adoptedFileId: withScene.adoptedFileId,
    ...(withScene.adoptedFileIdsByRatio
      ? { adoptedFileIdsByRatio: withScene.adoptedFileIdsByRatio }
      : {}),
  };
  const nextPlatforms: Partial<Record<CoverPlatformId, CoverPlatformPlan>> = {
    ...cover.platforms,
    [platform]: nextPlan,
  };
  const nextCover: VideoCover = {
    ...cover,
    platforms: nextPlatforms,
  };
  if (platform === 'youtube') {
    nextCover.scene = nextPlan.scene;
    nextCover.scenesByLayout = nextPlan.scenesByLayout;
    nextCover.characterNames = nextPlan.characterNames;
    nextCover.headline = nextPlan.headline;
    nextCover.headlines = nextPlan.headlines;
    nextCover.layout = nextPlan.layout;
    nextCover.elements = nextPlan.elements;
    nextCover.overrides = nextPlan.overrides;
    nextCover.groups = nextPlan.groups;
    nextCover.scrim = nextPlan.scrim;
  }
  return nextCover;
}
