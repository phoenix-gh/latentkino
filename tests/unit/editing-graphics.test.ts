import { describe, expect, test } from 'vitest';
import {
  canvasFitScale,
  cardColors,
  graphicAssEvents,
  graphicBounds,
  graphicFontStack,
  graphicFromAsset,
  graphicLayout,
  graphicsAt,
  imageLayout,
  parseScriptGraphicMarkers,
  type EditGraphic,
} from '../../src/features/editing/graphics';

const card: EditGraphic = {
  id: 'g1',
  template: 'card',
  startUs: 10_000_000,
  endUs: 14_500_000,
  lines: [
    {
      id: 'a',
      text: 'Take only + quantity.',
      atUs: 0,
      rows: ['Take only + quantity.'],
      widthEm: 10,
    },
    { id: 'b', text: 'Meaning: take a little', atUs: 1_000_000, widthEm: 11 },
  ],
};
const landscape = { width: 1920, height: 1080 };

describe('parseScriptGraphicMarkers', () => {
  test('reads generic and legacy vocabulary markers with a scene hint', () => {
    const script = [
      '第 3 场　内景. 厨房 - 上午',
      'Max',
      '(害怕又委屈)',
      "I didn't mean to!",
      "【词汇卡：I didn't mean to — Meaning: I did not do it on purpose】",
      '【冷开场】',
      '妈妈推门进来，看见满地面粉。',
      '【图文：角标｜LATER IN THIS EPISODE...】',
      '第 4 场　外景. 花园 - 中午',
      '【图文：标题｜Chapter 2】',
      '【图文：小结要点一｜小结要点二】',
      '【图文：】',
    ].join('\n');
    expect(parseScriptGraphicMarkers(script)).toEqual([
      {
        template: 'card',
        lines: ["I didn't mean to", 'Meaning: I did not do it on purpose'],
        hint: "第 3 场 · I didn't mean to!",
      },
      {
        template: 'corner',
        lines: ['LATER IN THIS EPISODE...'],
        hint: '第 3 场 · 妈妈推门进来，看见满地面粉。',
      },
      { template: 'title', lines: ['Chapter 2'], hint: '第 4 场' },
      // 省略模板名时按文字卡处理。
      { template: 'card', lines: ['小结要点一', '小结要点二'], hint: '第 4 场' },
    ]);
  });
});

describe('graphicLayout', () => {
  test('stacks card lines on the right of a landscape frame using measured widths', () => {
    const layout = graphicLayout(card, landscape);
    expect(layout.fontSize).toBe(54);
    const [first, second] = layout.boxes;
    expect(first).toMatchObject({ centerX: 1402, width: 604, startUs: 10_000_000 });
    expect(second.startUs).toBe(11_000_000);
    // 第二条在第一条下面，中间留出间隙；整组上下居中。
    expect(second.centerY - second.height / 2).toBeGreaterThan(first.centerY + first.height / 2);
    const top = first.centerY - first.height / 2;
    const bottom = second.centerY + second.height / 2;
    expect(Math.abs(top - (1080 - bottom))).toBeLessThanOrEqual(1);
    expect(first.background).toBe('#FFE14D');
  });

  test('position presets move the block to corners, above the subtitle area at the bottom', () => {
    const topLeft = graphicLayout({ ...card, position: 'top-left' }, landscape).boxes[0];
    expect(topLeft.centerX - topLeft.width / 2).toBe(43);
    expect(topLeft.centerY - topLeft.height / 2).toBe(43);
    const bottomRight = graphicLayout({ ...card, position: 'bottom-right' }, landscape).boxes;
    const last = bottomRight.at(-1)!;
    expect(last.centerY + last.height / 2).toBe(1080 - Math.round(1080 * 0.16));
    // 贴右对齐：各块右边缘相同。
    expect(bottomRight.map((box) => box.centerX + box.width / 2)).toEqual([1877, 1877]);
  });

  test('cards on the right of a portrait frame are centered lower and kept inside', () => {
    const [box] = graphicLayout(
      { ...card, lines: [{ id: 'w', text: 'x', atUs: 0, widthEm: 40 }] },
      { width: 1080, height: 1920 },
    ).boxes;
    expect(box.centerY - box.height / 2).toBe(Math.round(1920 * 0.55));
    expect(box.centerX - box.width / 2).toBeGreaterThanOrEqual(0);
    expect(box.centerX + box.width / 2).toBeLessThanOrEqual(1080);
  });

  test('corner sits top-left on a dark translucent box, title has no box', () => {
    const corner = graphicLayout(
      { ...card, template: 'corner', lines: [{ id: 'c', text: 'LATER', atUs: 0, widthEm: 3 }] },
      landscape,
    ).boxes[0];
    expect(corner.centerX - corner.width / 2).toBe(Math.round(1080 * 0.04));
    expect(corner.background).toBe('#000000B3');
    const title = graphicLayout(
      { ...card, template: 'title', lines: [{ id: 't', text: 'Chapter 1', atUs: 0 }] },
      landscape,
    );
    expect(title.boxes[0].background).toBeUndefined();
    expect(title.outline).toBeGreaterThan(0);
  });
});

describe('imageLayout', () => {
  test.each([
    { width: 1920, height: 540, position: 'top-left' as const, left: 0, top: 43 },
    { width: 540, height: 1080, position: 'bottom-right' as const, left: 1337, top: 0 },
    { width: 1920, height: 1080, position: 'bottom-right' as const, left: 0, top: 0 },
  ])('100% 子画布在 $position 预设下完整入画 ($width × $height)', (sample) => {
    const { width, height, position, left, top } = sample;
    const canvas = { name: '角标', width, height, layers: [] };
    const layout = imageLayout(
      {
        template: 'image',
        lines: [],
        image: { fileId: 'canvas', width, height },
        canvas,
        position,
        scale: canvasFitScale(canvas, landscape),
      },
      landscape,
    );
    expect(layout).toMatchObject({ left, top, width, height });
  });

  test('sizes the image by frame width, keeps its aspect and places it bottom-right by default', () => {
    const layout = imageLayout(
      { template: 'image', lines: [], image: { fileId: 'f', width: 400, height: 200 }, scale: 0.1 },
      landscape,
    );
    expect(layout).toEqual({ left: 1685, top: 811, width: 192, height: 96, opacity: 1 });
  });

  test('a custom center overrides the preset and keeps the image inside the frame', () => {
    const image = {
      template: 'image' as const,
      lines: [],
      image: { fileId: 'f', width: 400, height: 200 },
      scale: 0.1,
      position: 'top-left' as const,
    };
    // 192×96 的图片中心放在 (30%, 60%)。
    expect(imageLayout({ ...image, center: { x: 0.3, y: 0.6 } }, landscape)).toMatchObject({
      left: 480,
      top: 600,
    });
    // 中心拖到角上：整张图仍留在画面内。
    expect(imageLayout({ ...image, center: { x: 1, y: 1 } }, landscape)).toMatchObject({
      left: 1920 - 192,
      top: 1080 - 96,
    });
  });
});

describe('custom graphic position', () => {
  test('text boxes are centred on the custom center instead of the sample card column', () => {
    const custom = { ...card, position: 'right' as const, center: { x: 0.4, y: 0.5 } };
    const boxes = graphicLayout(custom, landscape).boxes;
    for (const box of boxes) expect(box.centerX).toBe(Math.round(0.4 * 1920));
    const bounds = graphicBounds(custom, landscape)!;
    expect(Math.abs(bounds.top + bounds.height / 2 - 540)).toBeLessThanOrEqual(1);
  });

  test('bounds cover every line of a text graphic and the whole image', () => {
    const bounds = graphicBounds(card, landscape)!;
    const boxes = graphicLayout(card, landscape).boxes;
    expect(bounds.width).toBe(Math.max(...boxes.map((box) => box.width)));
    expect(bounds.height).toBeGreaterThan(boxes[0].height + boxes[1].height);
    expect(
      graphicBounds(
        {
          template: 'image',
          lines: [],
          image: { fileId: 'f', width: 400, height: 200 },
          scale: 0.1,
          startUs: 0,
        },
        landscape,
      ),
    ).toEqual({ left: 1685, top: 811, width: 192, height: 96 });
    expect(graphicBounds({ ...card, lines: [] }, landscape)).toBeUndefined();
  });
});

describe('graphicsAt', () => {
  test('returns graphics visible at the time, lower tracks first', () => {
    const logo: EditGraphic = { ...card, id: 'logo', track: 2, startUs: 0, endUs: 60_000_000 };
    expect(graphicsAt([logo, card], 9_999_999)).toEqual([logo]);
    expect(graphicsAt([logo, card], 14_000_000)).toEqual([card, logo]);
    expect(graphicsAt([card], 14_500_000)).toEqual([]);
  });
});

describe('graphicFromAsset', () => {
  test('copies the look and gives the placed graphic its own id, track and default duration', () => {
    const placed = graphicFromAsset(
      { id: 'asset', origin: 'script', hint: '第 3 场', template: 'corner', lines: card.lines },
      { id: 'placed', startUs: 2_000_000, track: 2 },
    );
    expect(placed).toEqual({
      id: 'placed',
      template: 'corner',
      lines: card.lines,
      track: 2,
      startUs: 2_000_000,
      endUs: 6_000_000,
    });
    expect(placed.lines).not.toBe(card.lines);
  });
});

describe('graphicAssEvents', () => {
  test('draws a rounded box and text per line, each popping in at its own time', () => {
    const events = graphicAssEvents([card], landscape);
    expect(events).toHaveLength(4);
    expect(events[0]).toMatch(/^Dialogue: 2,0:00:10\.00,0:00:14\.50,Graphic,/);
    expect(events[0]).toContain('\\1c&H4DE1FF&');
    expect(events[0]).toContain('\\p1}m ');
    expect(events[1]).toMatch(/^Dialogue: 3,0:00:10\.00,0:00:14\.50,Graphic,/);
    expect(events[1]).toContain('\\fscx70\\fscy70\\t(0,200,\\fscx100\\fscy100)');
    expect(events[1].endsWith('}Take only + quantity.')).toBe(true);
    expect(events[2]).toMatch(/^Dialogue: 2,0:00:11\.00,/);
  });

  test('a chosen font overrides the default font on the text, not on the box', () => {
    const [box, text] = graphicAssEvents([{ ...card, font: 'KaiTi' }], landscape);
    expect(text).toContain('\\fnKaiTi\\fs');
    expect(box).not.toContain('\\fn');
    expect(graphicAssEvents([card], landscape)[1]).not.toContain('\\fn');
    // 预览和量字：选定字体在前，缺字由 Arial、微软雅黑补齐。
    expect(graphicFontStack('KaiTi')).toBe('"KaiTi", Arial, "Microsoft YaHei", sans-serif');
    expect(graphicFontStack()).toBe('Arial, "Microsoft YaHei", sans-serif');
  });

  test('upper tracks get higher layers and images are left to the overlay step', () => {
    const events = graphicAssEvents(
      [
        { ...card, track: 2 },
        {
          ...card,
          id: 'img',
          template: 'image',
          lines: [],
          image: { fileId: 'f', width: 1, height: 1 },
        },
      ],
      landscape,
    );
    expect(events).toHaveLength(4);
    expect(events[0]).toMatch(/^Dialogue: 4,/);
    expect(events[1]).toMatch(/^Dialogue: 5,/);
  });
});

describe('card colors', () => {
  test('custom background picks a readable text color and keeps opacity in the alpha channel', () => {
    expect(cardColors({ template: 'card', lines: [] })).toEqual({
      background: '#FFE14D',
      text: '#141414',
      opacity: 1,
      fill: '#FFE14D',
    });
    expect(
      cardColors({ template: 'card', lines: [], color: 'custom', background: '#1a3b8f' }),
    ).toMatchObject({ background: '#1A3B8F', text: '#FFFFFF' });
    expect(
      cardColors({
        template: 'card',
        lines: [],
        color: 'custom',
        background: '#F0F0F0',
        textColor: '#ff0000',
        backgroundOpacity: 0.5,
      }),
    ).toMatchObject({ text: '#FF0000', fill: '#F0F0F080' });
  });

  test('a mostly transparent card gets an outline, a fully transparent one has no box', () => {
    const faint = graphicLayout({ ...card, backgroundOpacity: 0.3 }, landscape);
    expect(faint.boxes[0].background).toBe('#FFE14D4D');
    expect(faint.outline).toBeGreaterThan(0);
    // 黄底默认深色字，描边用浅色。
    expect(faint.outlineColor).toBe('#FFFFFF');
    const solid = graphicLayout(card, landscape);
    expect(solid.outline).toBe(0);
    const clear = graphicLayout({ ...card, backgroundOpacity: 0 }, landscape);
    expect(clear.boxes[0].background).toBeUndefined();
  });

  test('ASS events carry the box alpha and the outline color', () => {
    const events = graphicAssEvents([{ ...card, backgroundOpacity: 0.3 }], landscape);
    // 不透明度 0.3（0x4D）在 ASS 里写作透明度 255-77=178（0xB2）。
    expect(events[0]).toContain('\\1a&HB2&');
    expect(events[1]).toContain('\\3c&HFFFFFF&');
  });
});
