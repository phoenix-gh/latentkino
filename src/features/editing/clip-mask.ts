/**
 * 片段遮罩：把片段画面裁成圆形、椭圆或圆角矩形，边缘羽化，形状外透明。
 * 遮罩图由 ffmpeg 的 geq 按这里生成的公式画出：预览用小图、导出用成片尺寸，同一公式，保证两边一致。
 */
export type MaskShape = 'circle' | 'ellipse' | 'rounded';

/**
 * 坐标与尺寸都是成片画面的比例（0–1）；羽化、圆角是短边的比例。
 * background 是 V1 上形状外（含羽化过渡）露出的底色 #RRGGBB，缺省为黑色；上层轨道形状外露出下层画面，不用底色。
 */
export interface ClipMask {
  shape: MaskShape;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  feather: number;
  radius?: number;
  background?: string;
}

export const DEFAULT_MASK_BACKGROUND = '#000000';

// 底色预设：黑、白、灰；其他颜色用取色器自定义。
export const MASK_BACKGROUNDS = [
  { value: '#000000', label: '黑色' },
  { value: '#FFFFFF', label: '白色' },
  { value: '#808080', label: '灰色' },
];

const HEX_COLOR = /^#[0-9A-F]{6}$/;

export const MASK_SHAPES: Record<MaskShape, { label: string }> = {
  circle: { label: '圆形' },
  ellipse: { label: '椭圆' },
  rounded: { label: '圆角矩形' },
};

// 新加遮罩时的默认值：放在画面中间，大小约占画面一半，柔和的边缘。
export const MASK_DEFAULTS: Record<MaskShape, ClipMask> = {
  circle: { shape: 'circle', centerX: 0.5, centerY: 0.5, width: 0.4, height: 0.4, feather: 0.06 },
  ellipse: { shape: 'ellipse', centerX: 0.5, centerY: 0.5, width: 0.6, height: 0.6, feather: 0.06 },
  rounded: {
    shape: 'rounded',
    centerX: 0.5,
    centerY: 0.5,
    width: 0.6,
    height: 0.6,
    feather: 0.02,
    radius: 0.08,
  },
};

const MIN_SIZE = 0.02;
export const MAX_FEATHER = 0.5;
const MAX_RADIUS = 0.5;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

/** 把参数夹到可用范围，界面和保存都用它。 */
export function normalizeMask(mask: ClipMask): ClipMask {
  const normalized: ClipMask = {
    shape: mask.shape,
    centerX: clamp(mask.centerX, 0, 1),
    centerY: clamp(mask.centerY, 0, 1),
    width: clamp(mask.width, MIN_SIZE, 1),
    height: clamp(mask.height, MIN_SIZE, 1),
    feather: clamp(mask.feather, 0, MAX_FEATHER),
  };
  if (mask.shape === 'rounded') normalized.radius = clamp(mask.radius ?? 0, 0, MAX_RADIUS);
  // 黑色是缺省值，不写进数据；非法颜色按缺省处理。
  const background = mask.background?.toUpperCase();
  if (background && HEX_COLOR.test(background) && background !== DEFAULT_MASK_BACKGROUND)
    normalized.background = background;
  return normalized;
}

/** 形状外的底色。 */
export function maskBackground(mask: ClipMask) {
  return mask.background ?? DEFAULT_MASK_BACKGROUND;
}

/** 遮罩图只由形状参数决定：缓存和生成都用这个键，只改底色时不必重新生成遮罩图。 */
export function maskShapeKey(mask: ClipMask) {
  const { background: _background, ...shape } = normalizeMask(mask);
  return JSON.stringify(shape);
}

/** 遮罩在画面里的像素位置：中心和半宽、半高。圆形的高由宽算出，保证在像素上是正圆。 */
export function maskBox(mask: ClipMask, frame: { width: number; height: number }) {
  const rx = (mask.width * frame.width) / 2;
  const ry = mask.shape === 'circle' ? rx : (mask.height * frame.height) / 2;
  return {
    cx: Math.round(mask.centerX * frame.width * 100) / 100,
    cy: Math.round(mask.centerY * frame.height * 100) / 100,
    rx: Math.round(rx * 100) / 100,
    ry: Math.round(ry * 100) / 100,
  };
}

function num(value: number) {
  return Number(value.toFixed(3));
}

/**
 * geq 的亮度公式：d 是像素到形状边界的有符号距离（里面为负），
 * 亮度 = 255 × clip(0.5 − d / 羽化宽度, 0, 1)，边界上一半透明，羽化带内线性过渡。
 */
export function maskExpression(mask: ClipMask, frame: { width: number; height: number }) {
  const { cx, cy, rx, ry } = maskBox(mask, frame);
  const shortSide = Math.min(frame.width, frame.height);
  const feather = num(Math.max(1, mask.feather * shortSide));
  let distance: string;
  if (mask.shape === 'rounded') {
    const radius = num(Math.min((mask.radius ?? 0) * shortSide, rx, ry));
    const qx = `(abs(X-${num(cx)})-${num(rx - radius)})`;
    const qy = `(abs(Y-${num(cy)})-${num(ry - radius)})`;
    distance = `(hypot(max(${qx},0),max(${qy},0))+min(max(${qx},${qy}),0)-${radius})`;
  } else {
    // 椭圆的距离用归一化半径近似：在边界附近足够准确，羽化看起来均匀。
    const normalized = `hypot((X-${num(cx)})/${num(rx)},(Y-${num(cy)})/${num(ry)})`;
    distance = `((${normalized}-1)*${num(Math.min(rx, ry))})`;
  }
  return `255*clip(0.5-${distance}/${feather},0,1)`;
}
