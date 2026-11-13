/**
 * 套用版式：内置元素回到版式位置并清掉旋转缩放，自加元素不动；拖动吸附：画布中线、其他元素边缘、阈值。
 */
import { describe, expect, test } from 'vitest';
import {
  applyLayoutPreset,
  coverElementSize,
  defaultCoverTemplate,
  migrateCoverTemplate,
  migrateVideoCover,
  newTextElement,
  resolveCoverElements,
  snapMove,
  setCoverScene,
  type CoverMeasure,
  type CoverTemplate,
  type VideoCover,
} from '../../src/shared/cover';

const measure: CoverMeasure = (text, fontSize) => text.length * fontSize * 0.6;

/** 套用后各内置元素的框（画面像素，未变换）。 */
function layoutBoxes(template: CoverTemplate, cover: VideoCover) {
  const boxes: Record<string, { left: number; right: number; top: number; bottom: number }> = {};
  for (const { element } of resolveCoverElements(template, cover)) {
    const size = coverElementSize({ element, headline: cover.headline, frame: FRAME, measure });
    const x = element.x * FRAME.width;
    const y = element.y * FRAME.height;
    boxes[element.id] = {
      left: x - size.width / 2,
      right: x + size.width / 2,
      top: y - size.height / 2,
      bottom: y + size.height / 2,
    };
  }
  return boxes;
}

const FRAME = { width: 1920, height: 1080 };

function docs() {
  const raw = defaultCoverTemplate('Slow English');
  const template = migrateCoverTemplate(raw, measure);
  const cover: VideoCover = migrateVideoCover(
    {
      scene: '',
      characterNames: [],
      headlines: [],
      headline: { text: 'WHAT HAPPENED TO THE CAKE?', emphasis: [] },
      layout: 'bottom',
    },
    raw,
    measure,
  );
  return { template, cover };
}

describe('套用版式', () => {
  test('异步生成结果只写回原版式，不覆盖切换后正在编辑的提示词', () => {
    const { template, cover } = docs();
    const left = applyLayoutPreset({
      template,
      cover: { ...cover, scene: '底部旧提示词' },
      layout: 'left',
      measure,
    });
    const edited = { ...left, scene: '左侧手动提示词' };
    const completed = setCoverScene(edited, '底部新生成提示词', 'bottom');
    expect(completed.layout).toBe('left');
    expect(completed.scene).toBe('左侧手动提示词');
    expect(applyLayoutPreset({ template, cover: completed, layout: 'bottom', measure }).scene).toBe(
      '底部新生成提示词',
    );
  });
  test('画面描述随版式保存，首次切换为空，手改和主动清空也能恢复', () => {
    const { template, cover } = docs();
    const original = { ...cover, scene: '旧封面的底部留白画面' };
    const left = applyLayoutPreset({ template, cover: original, layout: 'left', measure });
    expect(left.scene).toBe('');
    const bottom = applyLayoutPreset({
      template,
      cover: { ...left, scene: '人物在右边，左侧留白' },
      layout: 'bottom',
      measure,
    });
    expect(bottom.scene).toBe(original.scene);
    const restoredLeft = applyLayoutPreset({ template, cover: bottom, layout: 'left', measure });
    expect(restoredLeft.scene).toBe('人物在右边，左侧留白');
    const cleared = applyLayoutPreset({
      template,
      cover: { ...restoredLeft, scene: '' },
      layout: 'bottom',
      measure,
    });
    expect(applyLayoutPreset({ template, cover: cleared, layout: 'left', measure }).scene).toBe('');
    expect(applyLayoutPreset({ template, cover: bottom, layout: 'bottom', measure }).scene).toBe(
      original.scene,
    );
    expect(original.scene).toBe('旧封面的底部留白画面');
  });
  test('套用左侧版式把内置元素放回左侧并清掉旋转', () => {
    const { template, cover } = docs();
    const rotated: VideoCover = {
      ...cover,
      elements: cover.elements!.map((element) =>
        element.id === 'headline' ? { ...element, rotation: 30 } : element,
      ),
      overrides: { brand: { x: 0.8 } },
    };
    const next = applyLayoutPreset({ template, cover: rotated, layout: 'left', measure });
    const resolved = resolveCoverElements(template, next);
    const headline = resolved.find((item) => item.element.id === 'headline')!.element;
    const brand = resolved.find((item) => item.element.id === 'brand')!.element;
    expect(headline.rotation).toBe(0);
    expect(brand.x).toBeLessThan(0.5);
    expect(headline.x).toBeLessThan(0.5);
    expect(next.layout).toBe('left');
  });

  test('右侧竖排：文字都在右半边，并避开右下角时长标签和右上角角标', () => {
    const { template, cover } = docs();
    const next = applyLayoutPreset({ template, cover, layout: 'right', measure });
    const boxes = layoutBoxes(template, next);
    for (const id of ['brand', 'subtitle', 'headline']) {
      // 文字区从画面中线开始；框含露在字外的描边，留几像素余量。
      expect(boxes[id].left, id).toBeGreaterThanOrEqual(0.48 * 1920);
      // 右下角平台时长标签区（x ≥ 82%、y ≥ 86%）不放文字。
      expect(boxes[id].bottom <= 0.86 * 1080 || boxes[id].right <= 0.82 * 1920, id).toBe(true);
      // 不与右上角角标相交。
      const badge = boxes.badge;
      const overlaps =
        boxes[id].left < badge.right &&
        boxes[id].right > badge.left &&
        boxes[id].top < badge.bottom &&
        boxes[id].bottom > badge.top;
      expect(overlaps, id).toBe(false);
    }
    expect(next.layout).toBe('right');
  });

  test('顶部横排：文字都在画面上方约一半以内，从顶部开始排', () => {
    const { template, cover } = docs();
    const next = applyLayoutPreset({ template, cover, layout: 'top', measure });
    const boxes = layoutBoxes(template, next);
    for (const id of ['brand', 'headline']) {
      expect(boxes[id].bottom, id).toBeLessThanOrEqual(0.62 * 1080);
      expect(boxes[id].top, id).toBeGreaterThanOrEqual(0);
    }
    expect(Math.min(boxes.brand.top, boxes.subtitle.top)).toBeLessThanOrEqual(0.08 * 1080);
    // 本集标题在品牌标题下方（框含描边会略有重叠，按中心比较）。
    const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
    expect(middle(boxes.headline)).toBeGreaterThan(boxes.brand.bottom - 40);
    expect(middle(boxes.headline)).toBeGreaterThan(middle(boxes.brand));
  });

  test('套用版式不动自加元素', () => {
    const { template, cover } = docs();
    const extra = { ...newTextElement({ text: 'EP.12', font: 'Arial Black' }), x: 0.9, y: 0.1 };
    const next = applyLayoutPreset({
      template,
      cover: { ...cover, elements: [...cover.elements!, extra] },
      layout: 'left',
      measure,
    });
    expect(next.elements!.find((element) => element.id === extra.id)).toEqual(extra);
  });
});

describe('拖动吸附', () => {
  const frame = { width: 1920, height: 1080 };

  test('吸附画布中线', () => {
    const result = snapMove({
      box: { left: 905, right: 1005, top: 100, bottom: 150 },
      others: [],
      frame,
      threshold: 8,
    });
    expect(result.dx).toBe(5);
    expect(result.guides).toContainEqual({ orientation: 'vertical', position: 960 });
  });

  test('吸附其他元素左边', () => {
    const result = snapMove({
      box: { left: 304, right: 404, top: 500, bottom: 530 },
      others: [{ left: 300, right: 700, top: 100, bottom: 200 }],
      frame,
      threshold: 8,
    });
    expect(result.dx).toBe(-4);
  });

  test('超出阈值不吸附', () => {
    const result = snapMove({
      box: { left: 320, right: 420, top: 500, bottom: 530 },
      others: [{ left: 300, right: 700, top: 100, bottom: 200 }],
      frame,
      threshold: 8,
    });
    expect(result.dx).toBe(0);
    expect(result.guides.filter((guide) => guide.orientation === 'vertical')).toEqual([]);
  });
});
