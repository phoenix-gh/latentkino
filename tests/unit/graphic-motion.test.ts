import { expect, test } from 'vitest';
import {
  graphicMotionSchema,
  MOTION_RUNTIME_SCRIPT,
  motionRenderHash,
  resolvedMotionProps,
} from '../../src/features/editing/graphic-motion';
import {
  createMotionFromPreset,
  listMotionPresets,
  MOTION_PRESETS,
} from '../../src/features/editing/motion-presets';

test('graphicMotionSchema validates motion definition and resolves default props', () => {
  const parsed = graphicMotionSchema.parse({
    name: '弹入词汇卡',
    width: 1080,
    height: 360,
    script: 'window.renderFrame = function () {};',
    propSchema: [
      { key: 'title', label: '标题', type: 'text', defaultValue: 'Hello' },
      { key: 'accent', label: '主色', type: 'color', defaultValue: '#FFCC00' },
      { key: 'speed', label: '速度', type: 'number', defaultValue: 1, min: 0.5, max: 2 },
    ],
    props: { title: 'Upside Down' },
  });
  expect(parsed.fps).toBe(30);
  expect(resolvedMotionProps(parsed)).toEqual({
    title: 'Upside Down',
    accent: '#FFCC00',
    speed: 1,
  });
});

test('motionRenderHash is deterministic and changes when props, script, or duration changes', () => {
  const base = graphicMotionSchema.parse({
    name: 'Card',
    width: 640,
    height: 360,
    fps: 30,
    script: 'window.renderFrame = () => {};',
    propSchema: [{ key: 'title', label: 'Title', type: 'text', defaultValue: 'A' }],
    props: { title: 'A' },
  });
  const h1 = motionRenderHash(base, 2_000_000);
  const h2 = motionRenderHash({ ...base, name: 'Renamed' }, 2_000_000);
  const h3 = motionRenderHash({ ...base, props: { title: 'B' } }, 2_000_000);
  const h4 = motionRenderHash(base, 3_000_000);
  // 名称变化不影响渲染帧像素，哈希保持一致；参数或时长变化则哈希更新。
  expect(h1).toBe(h2);
  expect(h1).not.toBe(h3);
  expect(h1).not.toBe(h4);
});

test('MOTION_RUNTIME_SCRIPT exposes deterministic interpolate and spring helpers', () => {
  const sandboxWindow: Record<string, any> = {};
  const runner = new Function('window', MOTION_RUNTIME_SCRIPT);
  runner(sandboxWindow);
  const { interpolate, spring, clamp, easeOutCubic } = sandboxWindow.motion;

  expect(clamp(1.5, 0, 1)).toBe(1);
  expect(interpolate(0.5, [0, 1], [100, 200])).toBe(150);
  expect(interpolate(-1, [0, 1], [100, 200])).toBe(100);
  expect(interpolate(2, [0, 1], [100, 200])).toBe(200);
  expect(easeOutCubic(0)).toBe(0);
  expect(easeOutCubic(1)).toBe(1);
  expect(spring({ frame: 0, fps: 30 })).toBe(0);
  expect(spring({ frame: 30, fps: 30 })).toBeGreaterThan(0.95);
});

test('built-in motion presets are valid and transition presets adapt to landscape/portrait frames', () => {
  expect(listMotionPresets('graphic')).toHaveLength(4);
  expect(listMotionPresets('transition')).toHaveLength(4);
  for (const preset of MOTION_PRESETS) {
    const motion = createMotionFromPreset(preset.id);
    expect(motion).toBeDefined();
    expect(motion!.script).toContain('window.renderFrame');
  }
  const landscape = createMotionFromPreset('slash-wipe', {
    frame: { width: 1920, height: 1080 },
    props: { edgeColor: '#EF4444' },
  });
  expect(landscape).toMatchObject({ width: 1280, height: 720 });
  expect(landscape?.props?.edgeColor).toBe('#EF4444');

  const portrait = createMotionFromPreset('circle-iris', {
    frame: { width: 1080, height: 1920 },
  });
  expect(portrait).toMatchObject({ width: 720, height: 1280 });
});
