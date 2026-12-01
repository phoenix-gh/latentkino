/**
 * 封面数据类型。
 *
 * - 封面上的每一块都是一个元素（文字或图片），位置按画面宽高的比例记录，
 *   尺寸以画面高 1080 为基准，导出其他尺寸时按 coverFrameScale 换算。
 * - 系列元素放在模板里，每集都有；本集元素放在封面里。本集对系列元素的单独调整
 *   记在 overrides，不改模板，“设为系列默认”时才写回模板。
 * - 旧版字段（brandText、headlineNudge 等）只给迁移读取，新代码不写它们。
 */
import type { LegacyTextStyle, LegacyTransforms } from './legacy-layout';

export type CoverLayoutId = 'bottom' | 'left' | 'right' | 'top';

export type CoverTextRole = 'brand' | 'subtitle' | 'badge' | 'headline';

export interface CoverElementBase {
  id: string;
  /** 图层名。 */
  name: string;
  hidden?: boolean;
  /** 元素中心，相对画面宽、高（0–1）。 */
  x: number;
  y: number;
  /** 度，顺时针为正。 */
  rotation: number;
  scaleX: number;
  scaleY: number;
  /** 斜切角度（度）。 */
  skewX: number;
  skewY: number;
}

export interface CoverTextStyle {
  /** 字体族名：系统字体，或导入字体的族名。 */
  font: string;
  /** 导入字体时的媒体文件 id；渲染前要先加载。 */
  fontFileId?: string;
  /** 字号，以画面高 1080 为基准的像素。 */
  fontSize: number;
  fill: string;
  stroke: string;
  /** 描边宽度相对字号的倍数；0 为不描边。 */
  strokeWidth: number;
  shadow: boolean;
  align: 'left' | 'center' | 'right';
  /** 行高相对字号的倍数。 */
  lineHeight: number;
}

export type CoverAspectRatio = '16:9' | '4:3' | '3:4' | '9:16';

export type CoverPlatformId = 'youtube' | 'bilibili' | 'wechat' | 'xiaohongshu' | 'douyin';

/** 封面视觉排版风格：poster（电影海报无描边）、impact（强对比粗描边）、minimal（极简杂志）。 */
export type CoverDesignStyle = 'poster' | 'impact' | 'minimal';

export type CoverScrimPosition = 'none' | 'top' | 'bottom' | 'both';

/** 背景暗化渐变遮罩：在底图之上、文字之下，帮助无描边海报字体在亮背景上保持清晰。 */
export interface CoverScrim {
  position: CoverScrimPosition;
  /** 最深处不透明度（0–1）。 */
  strength: number;
  /** 渐变覆盖画面高度的比例（0.15–0.7），缺省 0.42。 */
  coverage?: number;
}

export interface CoverTextBackground {
  fill: string;
  /** 底块填充不透明度（0–1），缺省为 1。 */
  opacity?: number;
  /** 底块描边颜色；配合 borderWidth > 0 可做半透明细线胶囊角标。 */
  borderColor?: string;
  /** 底块描边粗细（1080 基准像素）；0 或缺省为无边框。 */
  borderWidth?: number;
  /** 圆角与内边距，以画面高 1080 为基准的像素。 */
  radius: number;
  padding: number;
  /** 水平内边距（1080 基准像素）；缺省时与 padding 相同，设宽可做修长胶囊。 */
  paddingX?: number;
  /** 底块最小宽高（1080 基准像素）：等级角标的底块大小固定，不随文字变化。 */
  minWidth?: number;
  minHeight?: number;
}

export interface CoverTextElement extends CoverElementBase {
  kind: 'text';
  /** 本集标题（role 为 headline）的内容取自封面的 headline，这里的 text 不用。 */
  text: string;
  style: CoverTextStyle;
  /** 底块：等级角标和贴纸用。 */
  background?: CoverTextBackground;
  /** 最大宽度，相对画面宽；超过换行。 */
  maxWidth?: number;
  /** 内置元素的身份：迁移、套用版式和本集标题内容绑定用。 */
  role?: CoverTextRole;
  /** 本集标题强调词的颜色。 */
  emphasisFill?: string;
}

export interface CoverImageElement extends CoverElementBase {
  kind: 'image';
  fileId: string;
  /** 宽度，相对画面高；高度按图片宽高比。 */
  width: number;
  opacity: number;
}

export type CoverElement = CoverTextElement | CoverImageElement;

/** 本集对系列元素的单独调整：任意属性的部分覆盖（style、background 整体替换）。 */
type Nullable<T> = { [K in keyof T]?: T[K] | null };

/**
 * 本集对系列元素的单独调整：任意属性的部分覆盖（style、background 整体替换）。
 * null 表示本集去掉模板里的这个值（例如不要底块、不限宽度）；JSON 会丢掉 undefined，所以用 null。
 */
export type CoverElementPatch = Nullable<Omit<CoverTextElement, 'id' | 'kind'>> &
  Nullable<Omit<CoverImageElement, 'id' | 'kind'>>;

export interface CoverHeadline {
  text: string;
  /** 需要换强调色的词：按空白切分后的下标。 */
  emphasis: number[];
}

export interface PublishText {
  title: string;
  description: string;
}

/** 封面设计预设：告诉 LLM 按哪种海报/缩略图思路来撰写生图提示词，用户可随时修改或恢复默认。 */
export interface CoverDesignPreset {
  id: string;
  name: string;
  description?: string;
  prompt: string;
}

export interface CoverTemplate {
  /** 系列元素；没有时由迁移从旧字段生成。 */
  elements?: CoverElement[];
  /** 系列默认的组合（元素 id）。 */
  groups?: string[][];
  /** 新建文字元素用的字体。 */
  defaultFont?: string;
  defaultLayout: CoverLayoutId;
  /** 画面风格描述（中文），生图时放在提示词最前面。 */
  imageStyle: string;
  /** 参考封面图片，供 AI 总结画面风格或作为生图视觉参考。 */
  sampleFileIds: string[];
  /** 写视频简介时的系列要求：频道名、标题格式、固定句子，或一段以前的简介作范例。 */
  descriptionGuide?: string;
  /** 项目级自定义的封面设计预设（按 id 覆盖内置预设或追加自定义预设）。 */
  designPresets?: CoverDesignPreset[];
  /** 旧版字段，只给迁移读取。 */
  brandText?: string;
  subtitleText?: string;
  badgeText?: string;
  brandStyle?: LegacyTextStyle;
  subtitleStyle?: LegacyTextStyle;
  headlineStyle?: LegacyTextStyle;
  headlineAccent?: string;
  badgeFill?: string;
  badgeTextColor?: string;
  elementTransforms?: LegacyTransforms;
}

/** AI 全绘制封面需要渲染在画面上的文字清单。 */
export interface CoverPosterTexts {
  /** 系列品牌名或双语标识（如 Hello, Wonder! / 你好，奇遇），留空则不画。 */
  brand?: string;
  /** 引题或副标题（如 周末开张啦！），留空则不画。 */
  subtitle?: string;
  /** 角落小标签（如 第10集 / A2 LEVEL），留空则不画。 */
  badge?: string;
  /** 画面核心大主标题。 */
  headline: string;
  /** 主标题里需要重点换色高亮的关键词/字（如 留一会儿）。 */
  emphasis?: string;
}

/** 封面上传的本地参考图引用（与图片生成工具保持一致，支持在提示词里 @ 引用）。 */
export interface CoverReferenceImageRef {
  id: string;
  fileId: string;
  name: string;
}

/** 单个发布平台的独立封面与发布文案方案。 */
export interface CoverPlatformPlan {
  /** 本平台选用的画幅（如 B 站支持 16:9 / 4:3，抖音支持 3:4 / 9:16）。 */
  aspectRatio: CoverAspectRatio;
  /** 排版视觉风格。 */
  style: CoverDesignStyle;
  /** 本平台封面画面描述及按版式记忆的描述。 */
  scene: string;
  scenesByLayout?: Partial<Record<CoverLayoutId, string>>;
  characterNames: string[];
  /** 本平台引用的项目素材版本 id（角色、场景、道具等，可在提示词中 @ 引用）。 */
  referenceAssetVersionIds?: string[];
  /** 本平台上传的本地参考图（与图片生成工具共用 reference_image 机制，可在提示词中 @ 引用）。 */
  referenceImages?: CoverReferenceImageRef[];
  /** 当前选用的封面设计预设 id。 */
  presetId?: string;
  /** 由 LLM 生成（用户可直接修改）的完整封面生图提示词，直接发送给生图模型出图。 */
  imagePrompt?: string;
  /** 用户给 AI 的额外创意/风格要求。 */
  userInstruction?: string;
  /** AI 全绘制海报的画面文字清单。 */
  posterTexts?: CoverPosterTexts;
  /** AI 全绘制海报的字体、配色、光影与排版视觉指导。 */
  visualStyle?: string;
  /** 生图时是否带上系列示例封面作为风格参考图（默认存在示例图时开启）。 */
  useSampleReference?: boolean;
  /** 本平台封面主标题与备选。 */
  headline: CoverHeadline;
  headlines: CoverHeadline[];
  layout: CoverLayoutId;
  elements?: CoverElement[];
  overrides?: Record<string, CoverElementPatch>;
  groups?: string[][];
  scrim?: CoverScrim;
  /** 严格按本平台字数规范保存的发布标题与简介。 */
  publishTitle: string;
  publishDescription: string;
  /** 后台管理的本平台独立封面素材、当前封面版本与采用结果。 */
  assetId?: string;
  backgroundVersionId?: string;
  adoptedFileId?: string;
  /** 多比例平台（如 B 站 16:9 / 4:3）按画幅分别记录的采用封面文件。 */
  adoptedFileIdsByRatio?: Partial<Record<CoverAspectRatio, string>>;
}

/** LLM 一次输出的完整平台封面与文案设计结果：核心为可直接送给生图模型的 imagePrompt 与平台合规发布文案。 */
export interface CoverAiDesign {
  /** 完整可直接送给生图模型的成品封面提示词（含画面构图、精确引号文字、字体配色与平台安全区）。 */
  imagePrompt?: string;
  scene: string;
  characters: string[];
  layout: CoverLayoutId;
  style: CoverDesignStyle;
  /** 供生图模型直接绘制整张海报的字体、配色、光影与版式指导。 */
  visualStyle?: string;
  scrim: CoverScrim;
  typography: {
    brandText?: string;
    subtitleText?: string;
    badgeText?: string;
    headline: CoverHeadline;
    headlines: CoverHeadline[];
    palette?: {
      headlineFill?: string;
      emphasisFill?: string;
      subtitleFill?: string;
      badgeFill?: string;
      badgeText?: string;
    };
  };
  publish: {
    title: string;
    description: string;
  };
  rationale?: string;
}

/** 3:4 竖版独立封面方案（兼容历史数据；新版本统一写入 platforms.wechat）。 */
export interface CoverPortraitVariant {
  scene: string;
  scenesByLayout?: Partial<Record<CoverLayoutId, string>>;
  characterNames: string[];
  headlines: CoverHeadline[];
  headline: CoverHeadline;
  layout: CoverLayoutId;
  elements?: CoverElement[];
  overrides?: Record<string, CoverElementPatch>;
  groups?: string[][];
  scrim?: CoverScrim;
}

export interface VideoCover {
  /** 画面描述（中文），只写画面，不写文字内容。 */
  scene: string;
  /** 各版式的底图画面描述；scene 是当前版式正在编辑的内容，旧数据只归属当前版式。 */
  scenesByLayout?: Partial<Record<CoverLayoutId, string>>;
  characterNames: string[];
  /** AI 给出的标题备选。 */
  headlines: CoverHeadline[];
  headline: CoverHeadline;
  /** 版式：生图时告诉模型哪里留白；“套用版式”按它摆放内置元素。 */
  layout: CoverLayoutId;
  /** 本集元素；没有时由迁移生成。 */
  elements?: CoverElement[];
  /** 本集对系列元素的单独调整，键为系列元素 id。 */
  overrides?: Record<string, CoverElementPatch>;
  /** 本集的组合；设置过（包括空列表）就不再用系列默认。 */
  groups?: string[][];
  /** 底图之上的柔和暗化渐变遮罩；缺省或 position 为 none 时不绘制。 */
  scrim?: CoverScrim;
  /** 按发布平台独立维护的封面画面、排版与发布文案。 */
  platforms?: Partial<Record<CoverPlatformId, CoverPlatformPlan>>;
  /** 3:4 竖版独立方案（兼容旧数据）；新界面统一维护在 platforms 中。 */
  portrait?: CoverPortraitVariant;
  /** 要写标题和简介的语言（PUBLISH_LANGUAGES 的代码）；未设置时为英语。 */
  publishLanguages?: string[];
  /** 各语言发布用的标题和简介；取消选中某种语言只是不显示，内容保留。 */
  publishTexts?: Record<string, PublishText>;
  /** 旧版只有一种语言时的标题和简介，视为英语；读取用 coverPublishTexts。 */
  publishTitle?: string;
  description?: string;
  /** 承载 16:9 底图版本的 frame 素材。 */
  assetId?: string;
  backgroundVersionId?: string;
  /** 承载 3:4 竖版底图版本的 frame 素材；未设置时 3:4 裁切横版底图。 */
  portraitAssetId?: string;
  portraitBackgroundVersionId?: string;
  /** 采用时渲染的封面 PNG；之后改模板不改这个文件。 */
  adoptedFileId?: string;
  /** 旧版字段，只给迁移读取。 */
  headlineNudge?: { x: number; y: number; scale: number };
  elementTransforms?: LegacyTransforms;
}
