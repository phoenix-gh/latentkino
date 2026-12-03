/**
 * 成片剪辑的图文：叠在画面上的文字和图片（词汇卡、知识点、角标、标题、logo 等）。
 *
 * - 图文素材（GraphicAsset）放在剪辑素材栏的「图文」页：从剧本标记提取、手动新建或导入图片，
 *   用户拖到图文轨上才成为时间轴上的图文（EditGraphic，素材的一份副本）。
 * - 图文轨可以有多条（graphicTrack 1–3），上面的轨道画在上层；每个图文可以选位置预设，
 *   全程显示的 logo 和中途弹出的词汇卡放在不同轨道、不同位置，互不遮挡。
 * - 文字图文一行一块，可以逐行晚一点出现；版式由 graphicLayout 计算，实时预览和导出共用。
 *   导出时文字走 ASS 字幕文件（libass），图片用 ffmpeg overlay 叠加（见 editing/service）。
 * - 色块宽度要包住文字，而导出在后台进程里没有浏览器可以量字：界面在新建或修改图文时
 *   用 canvas 量出折行结果和宽度（相对字号的倍数，见 graphics-measure），存进图文里。
 */

import type { Entity } from '../../shared/domain';
import type { GraphicCanvas } from './graphic-canvas';
import type { GraphicMotion } from './graphic-motion';

export type GraphicTemplate = 'card' | 'corner' | 'title' | 'image';
export type GraphicColor = 'yellow' | 'white' | 'purple';
export type GraphicPosition =
  'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'left' | 'center' | 'right';

export interface GraphicLine {
  id: string;
  /** 文字，可用换行分成几行。 */
  text: string;
  /** 相对图文开始的出现时刻（微秒），0 表示与图文同时出现。 */
  atUs: number;
  /** 界面量出的折行结果；导出按它分行。 */
  rows?: string[];
  /** 最宽一行的宽度相对字号的倍数（按图文字体的粗体量出）。 */
  widthEm?: number;
}

/** 图片图文引用的图片文件与原始尺寸（用来按宽度算出高度）。 */
export interface GraphicImage {
  fileId: string;
  /** 实际探测到的输入格式；旧图片没有此字段，播放时再探测。 */
  format?: 'still' | 'gif' | 'apng';
  width: number;
  height: number;
  /** 导入时的文件名，素材卡片上显示。 */
  name?: string;
}

/** 草稿、撤销栈和导出任务都需要保留快照；子画布和动态图文还要保留可重新编辑的媒体引用。 */
export function graphicMediaIds(graphics: readonly GraphicContent[]): string[] {
  const ids = new Set<string>();
  for (const graphic of graphics) {
    if (graphic.image) ids.add(graphic.image.fileId);
    for (const layer of graphic.canvas?.layers ?? []) {
      if (layer.kind === 'image') ids.add(layer.fileId);
    }
    if (graphic.motion?.videoFileId) ids.add(graphic.motion.videoFileId);
    for (const fileId of Object.values(graphic.motion?.assets ?? {})) {
      ids.add(fileId);
    }
  }
  return [...ids];
}

/** 图文的外观：文字、样式、位置；素材和时间轴上的图文共用。 */
export interface GraphicContent {
  template: GraphicTemplate;
  /** 文字行；图片图文为空数组。 */
  lines: GraphicLine[];
  /** 文字卡的底色：预设色，或 custom 表示用 background 自定义；其他模板忽略。 */
  color?: GraphicColor | 'custom';
  /** 自定义底色 #RRGGBB（color 为 custom 时使用）。 */
  background?: string;
  /** 自定义文字颜色 #RRGGBB；不填时按底色深浅自动选黑或白。 */
  textColor?: string;
  /** 文字卡背景的不透明度（0–1），缺省不透明；0 为只有文字。 */
  backgroundOpacity?: number;
  /** 位置预设；缺省按模板（见 defaultPosition）。 */
  position?: GraphicPosition;
  /**
   * 自定义位置：整组图文的中心，按画面宽高的比例（0–1）。在监视器或迷你画面上拖动得到，
   * 有值时代替位置预设；再点位置预设会清掉它。
   */
  center?: GraphicCenter;
  /** 图片宽度占画面宽度的比例（0.05–1）；只用于图片。 */
  scale?: number;
  /** 子画布相对完整入画尺寸的比例，独立于源集的成片画幅。 */
  canvasScale?: number;
  /** 不透明度（0.1–1）；只用于图片，缺省不透明。 */
  opacity?: number;
  /** 文字字体（GRAPHIC_FONTS 里的字体族名）；缺省为 Arial，中文由微软雅黑补齐。 */
  font?: GraphicFont;
  image?: GraphicImage;
  /** 可编辑的子画布。image 是同次应用时生成的透明快照，时间轴预览与导出共用。 */
  canvas?: GraphicCanvas;
  /** 类 Remotion 的代码驱动动态图文；image 为代表帧缩略图，motion.videoFileId 为透明 WebM。 */
  motion?: GraphicMotion;
}

export interface GraphicCenter {
  x: number;
  y: number;
}

export interface EditGraphic extends GraphicContent {
  id: string;
  startUs: number;
  endUs: number;
  /** 所在图文轨（1 起，数字大的在上层）；缺省为 1。 */
  track?: number;
}

/** 素材栏里的图文素材。origin 区分从剧本提取的（重新提取时替换）和用户自己加的。 */
export interface GraphicAsset extends GraphicContent {
  id: string;
  origin: 'script' | 'manual';
  /** 出处提示，如“第 3 场 · I didn't mean to!”，方便用户知道该拖到哪里。 */
  hint?: string;
}

/** 项目共享库保存独立快照；复制到本集后不再引用这条记录。 */
export interface SharedGraphicAsset extends Entity {
  projectId: string;
  asset: GraphicAsset;
}

export const MAX_GRAPHIC_TRACKS = 3;

export function graphicLabel(content: GraphicContent) {
  if (content.motion) return '动态图文';
  return content.canvas ? '自定义图文' : GRAPHIC_TEMPLATES[content.template].label;
}

export const GRAPHIC_TEMPLATES: Record<GraphicTemplate, { label: string; durationUs: number }> = {
  card: { label: '文字卡', durationUs: 4_500_000 },
  corner: { label: '角标', durationUs: 4_000_000 },
  title: { label: '标题', durationUs: 3_000_000 },
  image: { label: '图片', durationUs: 5_000_000 },
};

export const GRAPHIC_POSITIONS: Record<GraphicPosition, string> = {
  'top-left': '左上',
  'top-right': '右上',
  left: '左侧',
  center: '居中',
  right: '右侧',
  'bottom-left': '左下',
  'bottom-right': '右下',
};

export const GRAPHIC_COLORS: Record<
  GraphicColor,
  { label: string; background: string; text: string }
> = {
  yellow: { label: '黄色', background: '#FFE14D', text: '#141414' },
  white: { label: '白色', background: '#FFFFFF', text: '#141414' },
  purple: { label: '紫色', background: '#3B1F8E', text: '#FFFFFF' },
};

/** 图文最短显示时长。 */
export const MIN_GRAPHIC_US = 500_000;
/** 动画时长（毫秒）：淡入、弹出放大、淡出；预览的 CSS 动画用同样的数值。 */
export const GRAPHIC_FADE_IN_MS = 150;
export const GRAPHIC_POP_MS = 200;
export const GRAPHIC_FADE_OUT_MS = 200;
/** 弹出动画的起始缩放比例。 */
export const GRAPHIC_POP_FROM = 0.7;
/** 量字和导出用的缺省字体；Windows 上 libass 也用 Arial，中文由系统字体补齐。 */
export const GRAPHIC_FONT = 'Arial';

/**
 * 图文可选字体：Windows 常见中英文字体，按系统字体族名（英文名）记录，
 * 预览的 CSS、量字的 canvas 和导出的 libass 都按这个名字找系统字体。
 * 本机没装的字体在界面上不列出（见 graphics-fonts）。
 */
export const GRAPHIC_FONTS = [
  { family: 'Microsoft YaHei', label: '微软雅黑' },
  { family: 'DengXian', label: '等线' },
  { family: 'SimHei', label: '黑体' },
  { family: 'SimSun', label: '宋体' },
  { family: 'KaiTi', label: '楷体' },
  { family: 'FangSong', label: '仿宋' },
  { family: 'YouYuan', label: '幼圆' },
  { family: 'LiSu', label: '隶书' },
  { family: 'STXingkai', label: '华文行楷' },
  { family: 'Arial Black', label: 'Arial Black' },
  { family: 'Impact', label: 'Impact' },
  { family: 'Segoe UI', label: 'Segoe UI' },
  { family: 'Bahnschrift', label: 'Bahnschrift' },
  { family: 'Verdana', label: 'Verdana' },
  { family: 'Georgia', label: 'Georgia' },
  { family: 'Times New Roman', label: 'Times New Roman' },
  { family: 'Comic Sans MS', label: 'Comic Sans MS' },
] as const;
export type GraphicFont = (typeof GRAPHIC_FONTS)[number]['family'];

/** CSS 和 canvas 用的字体列表：选定字体在前，缺字时依次由 Arial、微软雅黑补齐，与导出接近。 */
export function graphicFontStack(font?: GraphicFont) {
  const fallback = `${GRAPHIC_FONT}, "Microsoft YaHei", sans-serif`;
  return font ? `"${font}", ${fallback}` : fallback;
}
/** 图片默认宽度（占画面宽度）。 */
export const DEFAULT_IMAGE_SCALE = 0.14;

const LINE_HEIGHT = 1.25;

/** 取最接近的偶数像素（至少 2）。 */
function even(value: number) {
  return Math.max(2, Math.round(value / 2) * 2);
}

export function defaultPosition(template: GraphicTemplate): GraphicPosition {
  if (template === 'card') return 'right';
  if (template === 'corner') return 'top-left';
  if (template === 'image') return 'bottom-right';
  return 'center';
}

interface TemplateMetrics {
  /** 字号相对画面短边的比例。 */
  fontRatio: number;
  /** 色块左右、上下内边距（相对字号）。 */
  padX: number;
  padY: number;
  /** 行与行之间的空隙（相对字号）。 */
  gap: number;
  /** 色块最大宽度（相对画面宽度），超出时界面量字会折行。 */
  maxWidthRatio: number;
}

const METRICS: Record<Exclude<GraphicTemplate, 'image'>, TemplateMetrics> = {
  card: { fontRatio: 0.05, padX: 0.6, padY: 0.32, gap: 0.35, maxWidthRatio: 0.44 },
  corner: { fontRatio: 0.032, padX: 0.5, padY: 0.25, gap: 0.25, maxWidthRatio: 0.5 },
  title: { fontRatio: 0.09, padX: 0, padY: 0, gap: 0.2, maxWidthRatio: 0.86 },
};

function metricsFor(template: GraphicTemplate) {
  return METRICS[template === 'image' ? 'card' : template];
}

/** 每行文字最多可以多宽（相对字号），供界面量字时折行。 */
export function maxLineEm(template: GraphicTemplate, frame: { width: number; height: number }) {
  const metrics = metricsFor(template);
  const fontSize = Math.min(frame.width, frame.height) * metrics.fontRatio;
  return (frame.width * metrics.maxWidthRatio - fontSize * metrics.padX * 2) / fontSize;
}

// 没有量过的文字按字符估算宽度：中日韩字符约 1 个字号，其余约 0.56 个字号。
function estimateEm(text: string) {
  let width = 0;
  for (const character of text) width += /[⺀-￿]/.test(character) ? 1 : 0.56;
  return width;
}

export interface GraphicBox {
  lineId: string;
  /** 色块中心与大小（画面像素）。 */
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  radius: number;
  rows: string[];
  /** 出现时刻（时间轴微秒）。 */
  startUs: number;
  background?: string;
  text: string;
}

export interface GraphicLayout {
  fontSize: number;
  boxes: GraphicBox[];
  /** 文字描边粗细：标题没有底色，总带描边；文字卡背景很透明时也加描边，保证看得清。 */
  outline: number;
  /** 描边颜色 #RRGGBB：与文字颜色相反的深色或浅色。 */
  outlineColor: string;
}

/** 底色是否偏亮（相对亮度超过一半），用来决定文字用黑还是白。 */
function isLight(hex: string) {
  const value = hex.replace('#', '');
  const [red, green, blue] = [0, 2, 4].map((offset) =>
    parseInt(value.slice(offset, offset + 2), 16),
  );
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 > 0.55;
}

/**
 * 文字卡的配色：预设色或自定义底色；文字颜色没有指定时按底色深浅自动选黑或白；
 * 不透明度写进底色的透明通道（#RRGGBBAA），预览和导出都按它画。
 */
export function cardColors(graphic: GraphicContent) {
  const preset =
    GRAPHIC_COLORS[graphic.color === 'custom' ? 'yellow' : (graphic.color ?? 'yellow')];
  const custom = graphic.color === 'custom' && graphic.background ? graphic.background : undefined;
  const background = (custom ?? preset.background).toUpperCase();
  const text = (
    graphic.textColor ?? (custom ? (isLight(custom) ? '#141414' : '#FFFFFF') : preset.text)
  ).toUpperCase();
  const opacity = Math.min(1, Math.max(0, graphic.backgroundOpacity ?? 1));
  const alpha = Math.round(opacity * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return { background, text, opacity, fill: opacity >= 1 ? background : background + alpha };
}

/**
 * 一组宽 width、总高 height 的内容按位置预设放在画面上，返回左上角。
 * 边距取画面短边的 4%；底部位置额外让出字幕区（画面高度的 16%），不和字幕重叠。
 * 竖屏的“右侧/左侧”放不下并排内容，改为水平居中、偏下（55% 高处），避开人物脸部。
 * 有自定义中心时按中心摆放，整组不超出画面。
 */
function placeBlock(
  position: GraphicPosition,
  frame: { width: number; height: number },
  size: { width: number; height: number },
  center?: GraphicCenter,
) {
  if (center) {
    const left = center.x * frame.width - size.width / 2;
    const top = center.y * frame.height - size.height / 2;
    return {
      left: Math.round(Math.min(Math.max(left, 0), Math.max(0, frame.width - size.width))),
      top: Math.round(Math.min(Math.max(top, 0), Math.max(0, frame.height - size.height))),
    };
  }
  const margin = Math.round(Math.min(frame.width, frame.height) * 0.04);
  const portrait = frame.height > frame.width;
  const bottomGap = Math.round(frame.height * 0.16);
  const sidePosition = position === 'left' || position === 'right';
  let left: number;
  if (position.endsWith('left') && !(portrait && sidePosition)) left = margin;
  else if (position.endsWith('right') && !(portrait && sidePosition))
    left = frame.width - margin - size.width;
  else left = (frame.width - size.width) / 2;
  let top: number;
  if (position.startsWith('top')) top = margin;
  else if (position.startsWith('bottom')) top = frame.height - bottomGap - size.height;
  else if (portrait && sidePosition) top = frame.height * 0.55;
  else top = (frame.height - size.height) / 2;
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * 文字图文的版式：一行一个色块（标题没有色块），按位置预设整组摆放，竖向堆叠。
 * 左右位置时各块贴同一侧对齐；居中、上下居中时各块水平居中。
 * 文字卡在横屏“右侧”时沿用样片的做法，各块以 73% 宽处为中心排列。
 */
export function graphicLayout(
  graphic: GraphicContent & { startUs: number },
  frame: { width: number; height: number },
): GraphicLayout {
  const metrics = metricsFor(graphic.template);
  const shortSide = Math.min(frame.width, frame.height);
  const fontSize = Math.round(shortSide * metrics.fontRatio);
  const margin = Math.round(shortSide * 0.04);
  const position = graphic.position ?? defaultPosition(graphic.template);
  const portrait = frame.height > frame.width;
  const sized = graphic.lines
    .filter((line) => line.text.trim())
    .map((line) => {
      const rows = line.rows?.length ? line.rows : line.text.split(/\r?\n/);
      const widthEm = line.widthEm ?? Math.max(...rows.map(estimateEm));
      // 宽度来自界面量字；量字后画面尺寸变了等情况下可能过宽，最多占满画面（留出边距）。
      // 宽高取偶数，色块中心落在整像素上。
      const width = even(
        Math.min(widthEm * fontSize + fontSize * metrics.padX * 2, frame.width - margin),
      );
      const height = even(rows.length * fontSize * LINE_HEIGHT + fontSize * metrics.padY * 2);
      return { line, rows, width, height };
    });
  const gap = Math.round(fontSize * metrics.gap);
  const totalHeight =
    sized.reduce((sum, item) => sum + item.height, 0) + gap * Math.max(0, sized.length - 1);
  const widest = Math.max(0, ...sized.map((item) => item.width));
  const block = placeBlock(position, frame, { width: widest, height: totalHeight }, graphic.center);
  const sampleCardColumn =
    graphic.template === 'card' && position === 'right' && !portrait && !graphic.center;
  const colors = cardColors(graphic);
  let top = block.top;
  const boxes: GraphicBox[] = sized.map(({ line, rows, width, height }) => {
    let centerX: number;
    if (sampleCardColumn) centerX = frame.width * 0.73;
    else if (block.left <= margin) centerX = block.left + width / 2;
    else if (block.left + widest >= frame.width - margin) centerX = block.left + widest - width / 2;
    else centerX = block.left + widest / 2;
    // 色块不超出画面左右边缘。
    centerX = Math.min(
      Math.max(centerX, width / 2 + margin / 2),
      frame.width - width / 2 - margin / 2,
    );
    const box: GraphicBox = {
      lineId: line.id,
      centerX: Math.round(centerX),
      centerY: Math.round(top + height / 2),
      width,
      height,
      radius: Math.round(Math.min(height / 2, fontSize * 0.7)),
      rows,
      startUs: graphic.startUs + line.atUs,
      // 背景完全透明时不画底，只留文字。
      background:
        graphic.template === 'card'
          ? colors.opacity > 0
            ? colors.fill
            : undefined
          : graphic.template === 'corner'
            ? '#000000B3'
            : undefined,
      text: graphic.template === 'card' ? colors.text : '#FFFFFF',
    };
    top += height + gap;
    return box;
  });
  // 背景不到一半不透明时，文字卡的字也加描边，避免糊进画面。
  const transparentCard = graphic.template === 'card' && colors.opacity < 0.5;
  const textColor = graphic.template === 'card' ? colors.text : '#FFFFFF';
  return {
    fontSize,
    boxes,
    outline:
      graphic.template === 'title' || transparentCard
        ? Math.max(2, Math.round(fontSize * 0.06))
        : 0,
    outlineColor: isLight(textColor) ? '#000000' : '#FFFFFF',
  };
}

/** 子画布完整入画时，其宽度占成片宽度的比例。 */
export function canvasFitScale(
  canvas: Pick<GraphicCanvas, 'width' | 'height'>,
  frame: { width: number; height: number },
) {
  return Math.min(1, (frame.height * canvas.width) / (frame.width * canvas.height));
}

/** 子画布或动态图文的逻辑尺寸；普通图片返回 undefined。 */
function graphicStageSize(graphic: GraphicContent) {
  return graphic.canvas ?? graphic.motion;
}

export function graphicRelativeScale(
  graphic: GraphicContent,
  frame: { width: number; height: number },
) {
  const stage = graphicStageSize(graphic);
  if (!stage) return graphic.scale ?? DEFAULT_IMAGE_SCALE;
  const legacyScale =
    graphic.scale === undefined
      ? DEFAULT_IMAGE_SCALE
      : graphic.scale / canvasFitScale(stage, frame);
  return Math.min(1, Math.max(0.05, graphic.canvasScale ?? legacyScale));
}

/** 旧文档以成片宽度保存大小。在原画幅上换算后，切换画幅或分享时保留同一百分比。 */
export function withRelativeCanvasScale<T extends GraphicContent>(
  graphic: T,
  frame: { width: number; height: number },
): T {
  if (!graphicStageSize(graphic) || graphic.scale === undefined) return graphic;
  const { scale, ...content } = graphic;
  return { ...content, canvasScale: graphicRelativeScale(graphic, frame) } as T;
}

/** 图片图文在画面上的位置和大小（像素，偶数，便于视频编码）。 */
export function imageLayout(graphic: GraphicContent, frame: { width: number; height: number }) {
  const image = graphic.image;
  const stage = graphicStageSize(graphic);
  const fit = stage ? canvasFitScale(stage, frame) : 1;
  const scale = Math.min(1, Math.max(0.05, graphicRelativeScale(graphic, frame))) * fit;
  const scaledWidth = frame.width * scale;
  const width = even(scaledWidth);
  const aspectSource = image ?? stage;
  const height = even(
    aspectSource
      ? ((stage ? scaledWidth : width) * aspectSource.height) / aspectSource.width
      : width,
  );
  const position = placeBlock(
    graphic.position ?? defaultPosition('image'),
    frame,
    { width, height },
    graphic.center,
  );
  // 子画布或动态图文按完整入画计算缩放，预设位置的留白最多占用剩余空间。
  if (stage && width <= frame.width && height <= frame.height) {
    position.left = Math.min(Math.max(0, position.left), frame.width - width);
    position.top = Math.min(Math.max(0, position.top), frame.height - height);
  }
  return { ...position, width, height, opacity: Math.min(1, Math.max(0.1, graphic.opacity ?? 1)) };
}

/**
 * 图文在画面上占的范围（像素）：图片是图片本身，文字是全部色块（含还没出现的行）的外框。
 * 拖动位置时以它的中心为起点；没有文字时返回 undefined。
 */
export function graphicBounds(
  graphic: GraphicContent & { startUs: number },
  frame: { width: number; height: number },
) {
  if (graphic.template === 'image') {
    const layout = imageLayout(graphic, frame);
    return { left: layout.left, top: layout.top, width: layout.width, height: layout.height };
  }
  const boxes = graphicLayout(graphic, frame).boxes;
  if (!boxes.length) return undefined;
  const left = Math.min(...boxes.map((box) => box.centerX - box.width / 2));
  const top = Math.min(...boxes.map((box) => box.centerY - box.height / 2));
  const right = Math.max(...boxes.map((box) => box.centerX + box.width / 2));
  const bottom = Math.max(...boxes.map((box) => box.centerY + box.height / 2));
  return { left, top, width: right - left, height: bottom - top };
}

/** 某一时刻正在显示的图文，按图文轨从下到上排好（后面的画在上层）。 */
export function graphicsAt(graphics: EditGraphic[], timeUs: number) {
  return graphics
    .filter((item) => item.startUs <= timeUs && timeUs < item.endUs)
    .sort((left, right) => (left.track ?? 1) - (right.track ?? 1));
}

/** 把素材变成时间轴上的图文：复制外观，从 startUs 开始显示模板默认时长。 */
export function graphicFromAsset(
  asset: GraphicAsset,
  input: { id: string; startUs: number; track: number },
): EditGraphic {
  const { origin: _origin, hint: _hint, id: _assetId, ...content } = structuredClone(asset);
  return {
    ...content,
    id: input.id,
    track: input.track,
    startUs: input.startUs,
    endUs: input.startUs + GRAPHIC_TEMPLATES[asset.template].durationUs,
  };
}

// ---------- ASS（导出烧进画面） ----------

function assTime(us: number) {
  const centiseconds = Math.max(0, Math.round(us / 10_000));
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${Math.floor(centiseconds / 360_000)}:${pad(Math.floor(centiseconds / 6000) % 60)}:${pad(
    Math.floor(centiseconds / 100) % 60,
  )}.${pad(centiseconds % 100)}`;
}

/** #RRGGBB（可带 AA 透明度）转成 ASS 颜色 &HBBGGRR&。 */
function assRgb(hex: string) {
  const value = hex.replace('#', '').toUpperCase();
  return `&H${value.slice(4, 6)}${value.slice(2, 4)}${value.slice(0, 2)}&`;
}

/** #RRGGBBAA 的透明度转成 ASS 的 &HAA&（ASS 里 00 为不透明）。 */
function assAlpha(hex: string) {
  const value = hex.replace('#', '');
  const opacity = value.length === 8 ? parseInt(value.slice(6, 8), 16) : 255;
  return `&H${(255 - opacity).toString(16).padStart(2, '0').toUpperCase()}&`;
}

// 圆角矩形路径（ASS 绘图，原点在左上，b 为三次贝塞尔）。字幕的圆角背景也用它画。
export function roundedRect(width: number, height: number, radius: number) {
  const k = 0.45 * radius;
  const w = width;
  const h = height;
  const r = radius;
  return [
    `m ${r} 0 l ${w - r} 0`,
    `b ${w - r + k} 0 ${w} ${r - k} ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h - r + k} ${w - r + k} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b ${r - k} ${h} 0 ${h - r + k} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 ${r - k} ${r - k} 0 ${r} 0`,
  ].join(' ');
}

function assText(text: string) {
  return text.replace(/\\/g, '＼').replace(/[{}]/g, (brace) => '\\' + brace);
}

/** 图文用的 ASS 样式行（居中对齐，粗体），放进 [V4+ Styles]。 */
export function graphicAssStyle() {
  return `Style: Graphic,${GRAPHIC_FONT},40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`;
}

/**
 * 文字图文的 ASS 事件（图片不在这里，导出时另用 overlay 叠加）：每行先画圆角底（绘图模式），
 * 再叠文字，二者以同一中心一起淡入、弹出放大，图文结束时一起淡出。
 * 层级按图文轨抬高（每条轨两层），上面的轨道盖住下面的，也都盖在字幕上面。
 */
export function graphicAssEvents(
  graphics: EditGraphic[],
  frame: { width: number; height: number },
) {
  const events: string[] = [];
  const animation = (template: GraphicTemplate) =>
    template === 'card'
      ? `\\fad(${GRAPHIC_FADE_IN_MS},${GRAPHIC_FADE_OUT_MS})\\fscx${GRAPHIC_POP_FROM * 100}\\fscy${
          GRAPHIC_POP_FROM * 100
        }\\t(0,${GRAPHIC_POP_MS},\\fscx100\\fscy100)`
      : `\\fad(${GRAPHIC_FADE_IN_MS * 2},${GRAPHIC_FADE_OUT_MS})`;
  const texts = graphics.filter((graphic) => graphic.template !== 'image');
  for (const graphic of [...texts].sort((left, right) => left.startUs - right.startUs)) {
    const layout = graphicLayout(graphic, frame);
    const baseLayer = 2 * (graphic.track ?? 1);
    for (const box of layout.boxes) {
      if (box.startUs >= graphic.endUs) continue;
      const start = assTime(box.startUs);
      const end = assTime(graphic.endUs);
      const position = `\\an5\\pos(${box.centerX},${box.centerY})`;
      const effects = animation(graphic.template);
      if (box.background)
        events.push(
          `Dialogue: ${baseLayer},${start},${end},Graphic,,0,0,0,,{${position}\\1c${assRgb(box.background)}` +
            `\\1a${assAlpha(box.background)}\\bord0\\shad0${effects}\\p1}` +
            roundedRect(box.width, box.height, box.radius),
        );
      const rows = box.rows.map(assText).join('\\N');
      // 选了字体时用 \fn 覆盖样式里的缺省字体。
      const font = graphic.font ? `\\fn${graphic.font}` : '';
      events.push(
        `Dialogue: ${baseLayer + 1},${start},${end},Graphic,,0,0,0,,{${position}${font}\\fs${layout.fontSize}` +
          `\\1c${assRgb(box.text)}\\bord${layout.outline}\\3c${assRgb(layout.outlineColor)}${effects}}${rows}`,
      );
    }
  }
  return events;
}

// ---------- 从剧本提取图文素材 ----------

export interface ScriptGraphicMarker {
  template: Exclude<GraphicTemplate, 'image'>;
  lines: string[];
  /** 出处：所在场次和标记上方最近的一行，如“第 3 场 · I didn't mean to!”。 */
  hint: string;
}

const TEMPLATE_NAMES: Record<string, ScriptGraphicMarker['template']> = {
  文字卡: 'card',
  角标: 'corner',
  标题: 'title',
};

const SCENE_HEADING = /^第\s*[\d一二三四五六七八九十百]+\s*场/;

/**
 * 读出图文标记的内容部分“模板｜第一行｜第二行”：第一段是已知模板名时作为模板，否则按文字卡；
 * 剧本正文的【图文：…】和讲解稿的“图文：…”行共用这一写法。没有文字时返回 undefined。
 */
export function parseGraphicSpec(
  body: string,
): { template: ScriptGraphicMarker['template']; lines: string[] } | undefined {
  const parts = body.split(/[｜|]/).map((part) => part.trim());
  const template = TEMPLATE_NAMES[parts[0]];
  const lines = (template ? parts.slice(1) : parts).filter(Boolean);
  if (!lines.length) return undefined;
  return { template: template ?? 'card', lines };
}

function shorten(text: string, length = 28) {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}

/**
 * 读出剧本里的图文标记，作为图文素材。标记单独成行，写法：
 *   【图文：文字卡｜第一行｜第二行】   模板可写文字卡、角标、标题，省略时按文字卡；
 *   【图文：第一行｜第二行】
 * 也兼容早先英语情景剧剧本里的【词汇卡：表达 — Meaning: 释义】（拆成两行的文字卡）。
 * 标记不决定时间位置，只记下出处提示，由用户把素材拖到时间轴上。
 */
export function parseScriptGraphicMarkers(script: string): ScriptGraphicMarker[] {
  const markers: ScriptGraphicMarker[] = [];
  let scene = '';
  let previous = '';
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const marker = /^【(图文|词汇卡)[:：]\s*(.+?)\s*】$/.exec(line);
    const hint = [scene, previous && shorten(previous)].filter(Boolean).join(' · ');
    if (marker?.[1] === '词汇卡') {
      const [phrase, meaning] = marker[2].split(/\s+[—–-]{1,2}\s+/, 2);
      const lines = [phrase, meaning].filter((text): text is string => !!text?.trim());
      if (lines.length) markers.push({ template: 'card', lines, hint });
      continue;
    }
    if (marker) {
      const spec = parseGraphicSpec(marker[2]);
      if (spec) markers.push({ ...spec, hint });
      continue;
    }
    const sceneHeading = SCENE_HEADING.exec(line);
    if (sceneHeading) {
      scene = sceneHeading[0].replace(/\s+/g, ' ');
      previous = '';
      continue;
    }
    // 其他【…】标记（如【冷开场】）和括号里的语气提示不作为出处。
    if (/^【.*】$/.test(line) || /^[(（].*[)）]$/.test(line)) continue;
    previous = line;
  }
  return markers;
}
