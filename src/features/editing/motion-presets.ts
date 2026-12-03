/**
 * 内置动态图文与动态过场预设库（类 Remotion）。
 *
 * UI 新建入口与外部 Agent（MCP `motionPresetId`）共用同一份预设定义，
 * 所有预设均通过 window.motion 确定性驱动，并暴露 propSchema 供属性面板直接调参。
 */
import {
  DEFAULT_MOTION_FPS,
  graphicMotionSchema,
  type GraphicMotion,
  type MotionPropField,
  type MotionPropValue,
} from './graphic-motion';

export type MotionPresetCategory = 'graphic' | 'transition';

export interface MotionPreset {
  id: string;
  category: MotionPresetCategory;
  name: string;
  description: string;
  defaultDurationSeconds: number;
  width: number;
  height: number;
  fps: number;
  html: string;
  css: string;
  script: string;
  propSchema: MotionPropField[];
}

export const MOTION_PRESETS: readonly MotionPreset[] = [
  // ---------- 动态图文预设 ----------
  {
    id: 'callout-card',
    category: 'graphic',
    name: '弹入要点卡',
    description: '玻璃质感圆角卡片 + 弹性弹入 + 底部进度条，适合重点提醒与知识点卡片',
    defaultDurationSeconds: 3,
    width: 920,
    height: 280,
    fps: DEFAULT_MOTION_FPS,
    html: `<div id="card" class="card">
  <div id="badge" class="badge"></div>
  <div id="title" class="title"></div>
  <div id="subtitle" class="subtitle"></div>
  <div class="bar-bg"><div id="bar" class="bar-fill"></div></div>
</div>`,
    css: `
.card {
  width: 860px;
  margin: 18px auto;
  padding: 24px 32px;
  border-radius: 24px;
  background: linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(30, 41, 59, 0.92));
  border: 3px solid var(--accent);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.42);
  font-family: "Microsoft YaHei", sans-serif;
  color: #ffffff;
  transform-origin: center;
}
.badge {
  display: inline-block;
  padding: 5px 14px;
  border-radius: 999px;
  background: var(--accent);
  color: #0f172a;
  font-weight: 800;
  font-size: 22px;
  margin-bottom: 10px;
}
.title {
  font-size: 42px;
  font-weight: 800;
  line-height: 1.25;
}
.subtitle {
  margin-top: 6px;
  font-size: 24px;
  color: #cbd5e1;
  line-height: 1.3;
}
.bar-bg {
  margin-top: 16px;
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  width: 0%;
}`,
    script: `window.renderFrame = function (state) {
  var card = document.getElementById('card');
  var badge = document.getElementById('badge');
  var title = document.getElementById('title');
  var subtitle = document.getElementById('subtitle');
  var bar = document.getElementById('bar');
  var accent = state.props.accent || '#38BDF8';
  card.style.setProperty('--accent', accent);
  badge.textContent = state.props.badge || '';
  badge.style.display = state.props.badge ? 'inline-block' : 'none';
  title.textContent = state.props.title || '';
  subtitle.textContent = state.props.subtitle || '';
  subtitle.style.display = state.props.subtitle ? 'block' : 'none';
  var enter = window.motion.spring({ frame: state.frame, fps: state.fps, config: { stiffness: 150, damping: 14 } });
  var exit = window.motion.interpolate(state.progress, [0.86, 1], [1, 0]);
  var scale = 0.86 + 0.14 * enter;
  var translateY = (1 - enter) * -28;
  card.style.opacity = String((0.75 + 0.25 * Math.min(1, enter)) * exit);
  card.style.transform = 'translateY(' + translateY.toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';
  bar.style.width = (window.motion.easeOutCubic(state.progress) * 100).toFixed(2) + '%';
};`,
    propSchema: [
      { key: 'badge', label: '标签', type: 'text', defaultValue: '核心提醒' },
      { key: 'title', label: '主标题', type: 'text', defaultValue: '关键结论一句话总结' },
      { key: 'subtitle', label: '补充说明', type: 'text', defaultValue: '简洁有力的要点说明' },
      { key: 'accent', label: '主题色', type: 'color', defaultValue: '#38BDF8' },
    ],
  },
  {
    id: 'stat-highlight',
    category: 'graphic',
    name: '高亮数据卡',
    description: '大号数字滚动递增 + 醒目主色强调，适合科普数据与风险警示',
    defaultDurationSeconds: 3,
    width: 680,
    height: 280,
    fps: DEFAULT_MOTION_FPS,
    html: `<div id="wrap" class="wrap">
  <div id="label" class="label"></div>
  <div class="metric"><span id="num" class="num">0</span><span id="unit" class="unit"></span></div>
  <div id="line" class="line"></div>
</div>`,
    css: `
.wrap {
  width: 620px;
  margin: 20px auto;
  padding: 26px 34px;
  border-radius: 24px;
  background: rgba(15, 23, 42, 0.92);
  border: 2px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
  font-family: "Microsoft YaHei", sans-serif;
  text-align: center;
}
.label {
  font-size: 28px;
  font-weight: 700;
  color: #e2e8f0;
  margin-bottom: 6px;
}
.metric {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 8px;
}
.num {
  font-size: 86px;
  font-weight: 900;
  line-height: 1.05;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.unit {
  font-size: 36px;
  font-weight: 800;
  color: #ffffff;
}
.line {
  height: 6px;
  margin: 14px auto 0;
  border-radius: 999px;
  background: var(--accent);
  width: 0%;
}`,
    script: `window.renderFrame = function (state) {
  var wrap = document.getElementById('wrap');
  var label = document.getElementById('label');
  var num = document.getElementById('num');
  var unit = document.getElementById('unit');
  var line = document.getElementById('line');
  var accent = state.props.accent || '#EF4444';
  wrap.style.setProperty('--accent', accent);
  label.textContent = state.props.label || '';
  unit.textContent = state.props.unit || '';
  var target = Number(state.props.value);
  if (!isFinite(target)) target = 5;
  var enter = window.motion.spring({ frame: state.frame, fps: state.fps, config: { stiffness: 160, damping: 15 } });
  var exit = window.motion.interpolate(state.progress, [0.85, 1], [1, 0]);
  var countProgress = window.motion.interpolate(state.progress, [0.05, 0.55], [0, 1], { easing: window.motion.easeOutExpo });
  var current = target * countProgress;
  num.textContent = Number.isInteger(target) ? String(Math.round(current)) : current.toFixed(1);
  wrap.style.opacity = String((0.75 + 0.25 * Math.min(1, enter)) * exit);
  wrap.style.transform = 'scale(' + (0.88 + 0.12 * enter).toFixed(4) + ')';
  line.style.width = (countProgress * 100).toFixed(1) + '%';
};`,
    propSchema: [
      { key: 'label', label: '数据说明', type: 'text', defaultValue: '风险飙升倍数' },
      {
        key: 'value',
        label: '目标数字',
        type: 'number',
        defaultValue: 5,
        min: 0,
        max: 100000,
        step: 1,
      },
      { key: 'unit', label: '单位后缀', type: 'text', defaultValue: '倍以上' },
      { key: 'accent', label: '强调色', type: 'color', defaultValue: '#EF4444' },
    ],
  },
  {
    id: 'chapter-banner',
    category: 'graphic',
    name: '章节标题条',
    description: '左侧竖条展开 + 主副标题滑入，适合分点讲解与章节过渡',
    defaultDurationSeconds: 2.5,
    width: 900,
    height: 196,
    fps: DEFAULT_MOTION_FPS,
    html: `<div id="box" class="box">
  <div id="bar" class="bar"></div>
  <div id="num" class="num"></div>
  <div class="texts">
    <div id="title" class="title"></div>
    <div id="subtitle" class="subtitle"></div>
  </div>
</div>`,
    css: `
.box {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 22px 30px;
  margin: 18px 24px;
  border-radius: 18px;
  background: rgba(15, 23, 42, 0.88);
  font-family: "Microsoft YaHei", sans-serif;
  overflow: hidden;
}
.bar {
  width: 10px;
  height: 92px;
  border-radius: 6px;
  background: var(--accent);
  transform-origin: top;
}
.num {
  font-size: 56px;
  font-weight: 900;
  color: var(--accent);
  line-height: 1;
}
.texts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.title {
  font-size: 40px;
  font-weight: 800;
  color: #ffffff;
  line-height: 1.2;
}
.subtitle {
  font-size: 22px;
  color: #94a3b8;
}`,
    script: `window.renderFrame = function (state) {
  var box = document.getElementById('box');
  var bar = document.getElementById('bar');
  var num = document.getElementById('num');
  var title = document.getElementById('title');
  var subtitle = document.getElementById('subtitle');
  box.style.setProperty('--accent', state.props.accent || '#F59E0B');
  num.textContent = state.props.index || '01';
  title.textContent = state.props.title || '';
  subtitle.textContent = state.props.subtitle || '';
  subtitle.style.display = state.props.subtitle ? 'block' : 'none';
  var enter = window.motion.interpolate(state.progress, [0, 0.28], [0, 1], { easing: window.motion.easeOutCubic });
  var exit = window.motion.interpolate(state.progress, [0.82, 1], [1, 0]);
  bar.style.transform = 'scaleY(' + (0.25 + 0.75 * enter).toFixed(4) + ')';
  box.style.opacity = String((0.75 + 0.25 * enter) * exit);
  box.style.transform = 'translateX(' + ((1 - enter) * -36).toFixed(2) + 'px)';
};`,
    propSchema: [
      { key: 'index', label: '章节编号', type: 'text', defaultValue: '01' },
      { key: 'title', label: '章节标题', type: 'text', defaultValue: '第一步：识别常见误区' },
      { key: 'subtitle', label: '副标题', type: 'text', defaultValue: 'KEY TAKEAWAY' },
      { key: 'accent', label: '主题色', type: 'color', defaultValue: '#F59E0B' },
    ],
  },
  {
    id: 'lower-third',
    category: 'graphic',
    name: '人物名牌条',
    description: '人物姓名与身份头衔科技感滑出名牌',
    defaultDurationSeconds: 3,
    width: 720,
    height: 164,
    fps: DEFAULT_MOTION_FPS,
    html: `<div id="plate" class="plate">
  <div id="accent" class="accent"></div>
  <div class="info">
    <div id="name" class="name"></div>
    <div id="role" class="role"></div>
  </div>
</div>`,
    css: `
.plate {
  display: inline-flex;
  align-items: stretch;
  margin: 18px 20px;
  border-radius: 14px;
  overflow: hidden;
  background: rgba(15, 23, 42, 0.9);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.38);
  font-family: "Microsoft YaHei", sans-serif;
}
.accent {
  width: 12px;
  background: var(--accent);
}
.info {
  padding: 16px 28px 16px 22px;
}
.name {
  font-size: 38px;
  font-weight: 800;
  color: #ffffff;
  line-height: 1.2;
}
.role {
  margin-top: 4px;
  font-size: 22px;
  color: #cbd5e1;
}`,
    script: `window.renderFrame = function (state) {
  var plate = document.getElementById('plate');
  var name = document.getElementById('name');
  var role = document.getElementById('role');
  plate.style.setProperty('--accent', state.props.accent || '#10B981');
  name.textContent = state.props.name || '';
  role.textContent = state.props.role || '';
  role.style.display = state.props.role ? 'block' : 'none';
  var enter = window.motion.spring({ frame: state.frame, fps: state.fps, config: { stiffness: 140, damping: 16 } });
  var exit = window.motion.interpolate(state.progress, [0.84, 1], [1, 0]);
  plate.style.opacity = String((0.75 + 0.25 * Math.min(1, enter)) * exit);
  plate.style.transform = 'translateX(' + ((1 - enter) * -48).toFixed(2) + 'px)';
};`,
    propSchema: [
      { key: 'name', label: '姓名', type: 'text', defaultValue: '未来医生 Dr. Nova' },
      { key: 'role', label: '身份头衔', type: 'text', defaultValue: '心血管健康科普主讲' },
      { key: 'accent', label: '主题色', type: 'color', defaultValue: '#10B981' },
    ],
  },

  // ---------- 动态过场预设 ----------
  {
    id: 'slash-wipe',
    category: 'transition',
    name: '斜切光带',
    description: '斜向深色色块配发光边缘扫过全屏，在正中间遮住接缝完成切换',
    defaultDurationSeconds: 0.8,
    width: 720,
    height: 1280,
    fps: 24,
    html: `<div id="wipe" class="wipe"></div>`,
    css: `
.wipe {
  position: absolute;
  inset: -25%;
  will-change: transform;
}`,
    script: `window.renderFrame = function (state) {
  var el = document.getElementById('wipe');
  var edge = state.props.edgeColor || '#38BDF8';
  var fill = state.props.fillColor || '#0F172A';
  var dir = state.props.direction === 'right-to-left' ? -1 : 1;
  el.style.background = 'linear-gradient(90deg, transparent 0%, ' + edge + ' 16%, ' + fill + ' 30%, ' + fill + ' 70%, ' + edge + ' 84%, transparent 100%)';
  var x = window.motion.interpolate(state.progress, [0, 1], [-140 * dir, 140 * dir], { easing: window.motion.easeInOutCubic });
  el.style.transform = 'skewX(-18deg) translateX(' + x.toFixed(2) + '%)';
};`,
    propSchema: [
      { key: 'edgeColor', label: '边缘光色', type: 'color', defaultValue: '#38BDF8' },
      { key: 'fillColor', label: '主体底色', type: 'color', defaultValue: '#0F172A' },
      {
        key: 'direction',
        label: '扫过方向',
        type: 'select',
        defaultValue: 'left-to-right',
        options: ['left-to-right', 'right-to-left'],
      },
    ],
  },
  {
    id: 'circle-iris',
    category: 'transition',
    name: '圆形光圈',
    description: '发光圆环从中心快速扩张盖满全屏，再收缩退场揭示下一段画面',
    defaultDurationSeconds: 0.8,
    width: 720,
    height: 1280,
    fps: 24,
    html: `<div class="stage"><div id="circle" class="circle"></div></div>`,
    css: `
.stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.circle {
  border-radius: 50%;
  transform-origin: center;
}`,
    script: `window.renderFrame = function (state) {
  var el = document.getElementById('circle');
  var fill = state.props.fillColor || '#0F172A';
  var ring = state.props.ringColor || '#38BDF8';
  var maxDim = Math.hypot(state.width, state.height) * 1.15;
  el.style.width = maxDim + 'px';
  el.style.height = maxDim + 'px';
  el.style.background = fill;
  el.style.boxShadow = '0 0 0 18px ' + ring;
  var scale = state.progress <= 0.5
    ? window.motion.interpolate(state.progress, [0, 0.45], [0, 1], { easing: window.motion.easeOutCubic })
    : window.motion.interpolate(state.progress, [0.55, 1], [1, 0], { easing: window.motion.easeInOutCubic });
  el.style.transform = 'scale(' + scale.toFixed(4) + ')';
  el.style.opacity = scale <= 0.002 ? '0' : '1';
};`,
    propSchema: [
      { key: 'fillColor', label: '主体底色', type: 'color', defaultValue: '#0F172A' },
      { key: 'ringColor', label: '光环颜色', type: 'color', defaultValue: '#38BDF8' },
    ],
  },
  {
    id: 'split-curtain',
    category: 'transition',
    name: '双门合拢',
    description: '双侧色块向中心合拢遮住接缝，亮线一闪后弹开',
    defaultDurationSeconds: 0.8,
    width: 720,
    height: 1280,
    fps: 24,
    html: `<div id="a" class="panel"></div><div id="b" class="panel"></div>`,
    css: `
.panel {
  position: absolute;
  box-sizing: border-box;
}`,
    script: `window.renderFrame = function (state) {
  var a = document.getElementById('a');
  var b = document.getElementById('b');
  var fill = state.props.fillColor || '#0F172A';
  var accent = state.props.accentColor || '#F59E0B';
  var vertical = state.props.axis === 'vertical';
  var cover = state.progress <= 0.5
    ? window.motion.interpolate(state.progress, [0, 0.44], [0, 1], { easing: window.motion.easeOutCubic })
    : window.motion.interpolate(state.progress, [0.56, 1], [1, 0], { easing: window.motion.easeInOutCubic });
  a.style.background = fill;
  b.style.background = fill;
  if (vertical) {
    a.style.left = '0'; a.style.right = '0'; a.style.top = '0'; a.style.height = '51%';
    a.style.borderBottom = '8px solid ' + accent;
    b.style.left = '0'; b.style.right = '0'; b.style.bottom = '0'; b.style.height = '51%';
    b.style.borderTop = '8px solid ' + accent;
    a.style.transform = 'translateY(' + (-(1 - cover) * 105).toFixed(2) + '%)';
    b.style.transform = 'translateY(' + ((1 - cover) * 105).toFixed(2) + '%)';
  } else {
    a.style.top = '0'; a.style.bottom = '0'; a.style.left = '0'; a.style.width = '51%';
    a.style.borderRight = '8px solid ' + accent;
    b.style.top = '0'; b.style.bottom = '0'; b.style.right = '0'; b.style.width = '51%';
    b.style.borderLeft = '8px solid ' + accent;
    a.style.transform = 'translateX(' + (-(1 - cover) * 105).toFixed(2) + '%)';
    b.style.transform = 'translateX(' + ((1 - cover) * 105).toFixed(2) + '%)';
  }
};`,
    propSchema: [
      { key: 'fillColor', label: '面板颜色', type: 'color', defaultValue: '#0F172A' },
      { key: 'accentColor', label: '亮线颜色', type: 'color', defaultValue: '#F59E0B' },
      {
        key: 'axis',
        label: '合拢方向',
        type: 'select',
        defaultValue: 'horizontal',
        options: ['horizontal', 'vertical'],
      },
    ],
  },
  {
    id: 'glitch-flash',
    category: 'transition',
    name: '故障扫描',
    description: '多条科技感霓虹横条交错闪切扫过画面，适合快节奏转场',
    defaultDurationSeconds: 0.6,
    width: 720,
    height: 1280,
    fps: 24,
    html: `<div id="bars" class="bars"></div>`,
    css: `
.bars {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
}
.bar {
  flex: 1;
}`,
    script: `window.renderFrame = function (state) {
  var container = document.getElementById('bars');
  var c1 = state.props.primaryColor || '#22D3EE';
  var c2 = state.props.secondaryColor || '#F43F5E';
  var count = 8;
  if (container.children.length !== count) {
    container.innerHTML = '';
    for (var i = 0; i < count; i++) {
      var div = document.createElement('div');
      div.className = 'bar';
      container.appendChild(div);
    }
  }
  var intensity = state.progress <= 0.5
    ? window.motion.interpolate(state.progress, [0, 0.45], [0, 1])
    : window.motion.interpolate(state.progress, [0.55, 1], [1, 0]);
  for (var j = 0; j < count; j++) {
    var bar = container.children[j];
    var phase = ((j * 37 + state.frame * 13) % 10) / 10;
    var offset = (1 - intensity) * (j % 2 === 0 ? -120 : 120);
    bar.style.background = j % 3 === 0 ? c1 : j % 3 === 1 ? c2 : '#0F172A';
    bar.style.opacity = String(Math.min(1, intensity * (1.2 + phase * 0.4)));
    bar.style.transform = 'translateX(' + offset.toFixed(1) + '%)';
  }
};`,
    propSchema: [
      { key: 'primaryColor', label: '主霓虹色', type: 'color', defaultValue: '#22D3EE' },
      { key: 'secondaryColor', label: '副霓虹色', type: 'color', defaultValue: '#F43F5E' },
    ],
  },
];

export function listMotionPresets(category?: MotionPresetCategory): MotionPreset[] {
  if (!category) return [...MOTION_PRESETS];
  return MOTION_PRESETS.filter((preset) => preset.category === category);
}

export function getMotionPreset(id: string): MotionPreset | undefined {
  return MOTION_PRESETS.find((preset) => preset.id === id);
}

/**
 * 基于预设生成可直接渲染的 GraphicMotion。
 * 过场类预设会根据当前成片画幅（横屏/竖屏/方形）自动匹配逻辑分辨率。
 */
export function createMotionFromPreset(
  presetId: string,
  options?: {
    frame?: { width: number; height: number };
    props?: Record<string, MotionPropValue>;
  },
): GraphicMotion | undefined {
  const preset = getMotionPreset(presetId);
  if (!preset) return undefined;
  let width = preset.width;
  let height = preset.height;
  if (preset.category === 'transition' && options?.frame) {
    const { width: frameW, height: frameH } = options.frame;
    if (frameW > frameH) {
      width = 1280;
      height = 720;
    } else if (frameW === frameH) {
      width = 1080;
      height = 1080;
    } else {
      width = 720;
      height = 1280;
    }
  }
  const defaultProps: Record<string, MotionPropValue> = {};
  for (const field of preset.propSchema) {
    defaultProps[field.key] = field.defaultValue;
  }
  return graphicMotionSchema.parse({
    name: preset.name,
    width,
    height,
    fps: preset.fps,
    html: preset.html,
    css: preset.css,
    script: preset.script,
    propSchema: preset.propSchema,
    props: { ...defaultProps, ...(options?.props ?? {}) },
  });
}
