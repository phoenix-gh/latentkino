/**
 * 类 Remotion 的动态图文（Motion Graphic）定义、校验与沙箱运行时辅助函数。
 *
 * 动态图文由受控的 HTML/CSS + 确定性 JS 渲染函数 `window.renderFrame(state)` 驱动，
 * 同时可声明 `propSchema` 与 `props`，让用户在界面属性面板像 Remotion Studio 一样微调参数，
 * 或让外部 agent 局部修改 `props` 而无需重写脚本。
 */
import { z } from 'zod';
import { MAX_CANVAS_SIDE } from './graphic-canvas';

export const MIN_MOTION_FPS = 12;
export const MAX_MOTION_FPS = 60;
export const DEFAULT_MOTION_FPS = 30;
/** 单条动态图文最长渲染时长（秒），防止误提交超长动画阻塞离屏渲染。 */
export const MAX_MOTION_DURATION_SECONDS = 30;
export const MAX_MOTION_FRAMES = 900;
export const MAX_MOTION_PROPS = 30;
export const MAX_MOTION_ASSETS = 16;

const sideSchema = z.number().int().min(32).max(MAX_CANVAS_SIDE);
const propKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(
    /^[a-zA-Z_][a-zA-Z0-9_-]*$/,
    '参数键名需以字母或下划线开头，仅含字母、数字、下划线或连字符',
  );
const hexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, '颜色格式应为 #RRGGBB');

/** 属性面板可编辑的参数字段定义（文本、颜色、数值、开关、下拉选项）。 */
export const motionPropFieldSchema = z.discriminatedUnion('type', [
  z.object({
    key: propKeySchema,
    label: z.string().trim().min(1).max(60),
    type: z.literal('text'),
    defaultValue: z.string().max(1000),
  }),
  z.object({
    key: propKeySchema,
    label: z.string().trim().min(1).max(60),
    type: z.literal('color'),
    defaultValue: hexColorSchema,
  }),
  z.object({
    key: propKeySchema,
    label: z.string().trim().min(1).max(60),
    type: z.literal('number'),
    defaultValue: z.number().finite(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().positive().finite().optional(),
  }),
  z.object({
    key: propKeySchema,
    label: z.string().trim().min(1).max(60),
    type: z.literal('boolean'),
    defaultValue: z.boolean(),
  }),
  z.object({
    key: propKeySchema,
    label: z.string().trim().min(1).max(60),
    type: z.literal('select'),
    defaultValue: z.string().min(1).max(100),
    options: z.array(z.string().min(1).max(100)).min(1).max(30),
  }),
]);

export const motionPropValueSchema = z.union([
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
]);

export const motionPropsRecordSchema = z
  .record(propKeySchema, motionPropValueSchema)
  .refine((record) => Object.keys(record).length <= MAX_MOTION_PROPS, '参数数量超过上限');

export const motionAssetsRecordSchema = z
  .record(propKeySchema, z.string().uuid())
  .refine((record) => Object.keys(record).length <= MAX_MOTION_ASSETS, '引用图片数量超过上限');

export const graphicMotionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  width: sideSchema,
  height: sideSchema,
  fps: z.number().int().min(MIN_MOTION_FPS).max(MAX_MOTION_FPS).default(DEFAULT_MOTION_FPS),
  html: z.string().max(40_000).optional(),
  css: z.string().max(40_000).optional(),
  script: z.string().trim().min(1).max(60_000),
  propSchema: z
    .array(motionPropFieldSchema)
    .max(MAX_MOTION_PROPS)
    .refine(
      (fields) => new Set(fields.map((field) => field.key)).size === fields.length,
      'propSchema 中不能包含重复的 key',
    )
    .optional(),
  props: motionPropsRecordSchema.optional(),
  assets: motionAssetsRecordSchema.optional(),
  videoFileId: z.string().min(1).optional(),
  renderHash: z.string().min(1).max(128).optional(),
});

export type MotionPropField = z.infer<typeof motionPropFieldSchema>;
export type MotionPropValue = z.infer<typeof motionPropValueSchema>;
export type GraphicMotion = z.infer<typeof graphicMotionSchema>;

/** 合并 propSchema 默认值与当前 props 覆盖值，供脚本读取与属性面板展示。 */
export function resolvedMotionProps(
  motion: Pick<GraphicMotion, 'propSchema' | 'props'>,
): Record<string, MotionPropValue> {
  const result: Record<string, MotionPropValue> = {};
  for (const field of motion.propSchema ?? []) {
    result[field.key] = field.defaultValue;
  }
  if (motion.props) {
    for (const [key, value] of Object.entries(motion.props)) {
      result[key] = value;
    }
  }
  return result;
}

/** 纯 JS 确定性哈希（64 位 FNV-1a + 反向混淆），浏览器与 Node 环境均可安全调用。 */
function deterministicHash(text: string): string {
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index++) {
    const code = BigInt(text.charCodeAt(index));
    h1 = ((h1 ^ code) * prime) & mask;
    h2 = ((h2 ^ (code + BigInt(index + 1))) * prime) & mask;
  }
  return h1.toString(16).padStart(16, '0') + h2.toString(16).padStart(16, '0');
}

/**
 * 计算影响逐帧渲染结果的内容哈希（代码、画布尺寸、帧率、参数、引用图片与显示时长）。
 * 仅修改时间轴位置/轨道/缩放/不透明度时哈希不变，可直接复用已渲染的透明 WebM。
 */
export function motionRenderHash(
  motion: Omit<GraphicMotion, 'videoFileId' | 'renderHash'>,
  durationUs: number,
): string {
  const durationMs = Math.max(1, Math.round(durationUs / 1000));
  const sortedProps = Object.entries(resolvedMotionProps(motion)).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const sortedAssets = Object.entries(motion.assets ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const payload = JSON.stringify({
    width: motion.width,
    height: motion.height,
    fps: motion.fps,
    durationMs,
    html: motion.html ?? '',
    css: motion.css ?? '',
    script: motion.script,
    props: sortedProps,
    assets: sortedAssets,
  });
  return deterministicHash(payload);
}

/**
 * 注入沙箱页面的全局辅助工具 `window.motion`（纯数学确定性函数，无副作用）。
 * 风格对齐 Remotion 常用原语（interpolate / spring / clamp / 常用缓动），便于 agent 编写动效。
 */
export const MOTION_RUNTIME_SCRIPT = `
(function () {
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }
  function easeOutCubic(t) {
    var x = clamp(t, 0, 1);
    return 1 - Math.pow(1 - x, 3);
  }
  function easeInOutCubic(t) {
    var x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
  function easeOutExpo(t) {
    var x = clamp(t, 0, 1);
    return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
  }
  function easeOutBack(t) {
    var x = clamp(t, 0, 1);
    var c1 = 1.70158;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  function interpolate(input, inputRange, outputRange, options) {
    if (!inputRange || !outputRange || inputRange.length < 2 || inputRange.length !== outputRange.length) {
      return outputRange && outputRange.length ? outputRange[0] : 0;
    }
    var extrapolateLeft = (options && options.extrapolateLeft) || 'clamp';
    var extrapolateRight = (options && options.extrapolateRight) || 'clamp';
    var easing = (options && options.easing) || function (v) { return v; };
    var seg = 0;
    for (var i = 0; i < inputRange.length - 1; i++) {
      seg = i;
      if (input <= inputRange[i + 1]) break;
    }
    var inMin = inputRange[seg];
    var inMax = inputRange[seg + 1];
    var outMin = outputRange[seg];
    var outMax = outputRange[seg + 1];
    if (inMax === inMin) return outMax;
    var rawT = (input - inMin) / (inMax - inMin);
    if (rawT < 0 && extrapolateLeft === 'clamp') rawT = 0;
    if (rawT > 1 && extrapolateRight === 'clamp') rawT = 1;
    var eased = rawT >= 0 && rawT <= 1 ? easing(rawT) : rawT;
    return outMin + (outMax - outMin) * eased;
  }
  function spring(params) {
    var frame = (params && params.frame) || 0;
    var fps = (params && params.fps) || 30;
    var cfg = (params && params.config) || {};
    var mass = cfg.mass || 1;
    var stiffness = cfg.stiffness || 120;
    var damping = cfg.damping || 14;
    if (frame <= 0) return 0;
    var t = frame / fps;
    var omega = Math.sqrt(stiffness / mass);
    var zeta = damping / (2 * Math.sqrt(stiffness * mass));
    if (zeta < 1) {
      var wd = omega * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta * omega / wd) * Math.sin(wd * t));
    }
    if (zeta === 1) {
      return 1 - Math.exp(-omega * t) * (1 + omega * t);
    }
    var r1 = -omega * (zeta - Math.sqrt(zeta * zeta - 1));
    var r2 = -omega * (zeta + Math.sqrt(zeta * zeta - 1));
    var c2 = r1 / (r1 - r2);
    var c1 = 1 - c2;
    return 1 - (c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t));
  }
  window.motion = {
    clamp: clamp,
    interpolate: interpolate,
    spring: spring,
    easeOutCubic: easeOutCubic,
    easeInOutCubic: easeInOutCubic,
    easeOutExpo: easeOutExpo,
    easeOutBack: easeOutBack
  };
})();
`;
