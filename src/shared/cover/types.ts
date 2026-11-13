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

export interface CoverTextBackground {
  fill: string;
  /** 圆角与内边距，以画面高 1080 为基准的像素。 */
  radius: number;
  padding: number;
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
  /** 参考封面图片，供 AI 总结画面风格。 */
  sampleFileIds: string[];
  /** 写视频简介时的系列要求：频道名、标题格式、固定句子，或一段以前的简介作范例。 */
  descriptionGuide?: string;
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
  /** 要写标题和简介的语言（PUBLISH_LANGUAGES 的代码）；未设置时为英语。 */
  publishLanguages?: string[];
  /** 各语言发布用的标题和简介；取消选中某种语言只是不显示，内容保留。 */
  publishTexts?: Record<string, PublishText>;
  /** 旧版只有一种语言时的标题和简介，视为英语；读取用 coverPublishTexts。 */
  publishTitle?: string;
  description?: string;
  /** 承载底图版本的 frame 素材。 */
  assetId?: string;
  backgroundVersionId?: string;
  /** 采用时渲染的 YouTube 尺寸 PNG；之后改模板不改这个文件。 */
  adoptedFileId?: string;
  /** 旧版字段，只给迁移读取。 */
  headlineNudge?: { x: number; y: number; scale: number };
  elementTransforms?: LegacyTransforms;
}
