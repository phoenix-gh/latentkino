import { describe, expect, test } from 'vitest';
import {
  BUILTIN_SUBTITLE_STYLE,
  normalizeSubtitleStyle,
  resolveSubtitleStyle,
  subtitleBackgroundCss,
} from '../../src/features/editing/subtitle-style';
import { buildAss, subtitleAnchor } from '../../src/features/editing/subtitles';

const frame = { width: 1920, height: 1080 };

test('竖屏字幕可按轴覆盖位置，文字和背景在成片边缘仍完整可见', () => {
  const portrait = { width: 1080, height: 1920 };
  const look = resolveSubtitleStyle(
    { positionX: 0.8, positionY: 0.7, background: '#000000' },
    { positionY: 0.1 },
  );
  const layout = { rows: ['A', 'B'], width: 300 };
  expect(subtitleAnchor(portrait, look, layout, 80)).toEqual({ x: 864, y: 192 });
  expect(subtitleAnchor(portrait, { ...look, positionX: 0, positionY: 0 }, layout, 0)).toEqual({
    x: 166,
    y: 146,
  });
  expect(subtitleAnchor(portrait, { ...look, positionX: 1, positionY: 1 }, layout, 0)).toEqual({
    x: 914,
    y: 1904,
  });
  const ass = buildAss(
    [{ id: 'cue', text: 'A\nB', startUs: 0, endUs: 1000000, style: { positionY: 0.1 } }],
    portrait,
    [],
    look,
    { cue: layout },
  );
  expect(ass).toContain('\\pos(864,192)\\q2}A\\NB');
  expect(ass).toContain('\\an2\\pos(864,208)\\1c');
});

describe('resolveSubtitleStyle', () => {
  test('a subtitle overrides only the fields it sets; the rest follow the video default', () => {
    const videoDefault = { maxWidth: 0.7, background: '#000000', backgroundOpacity: 0.5 };
    expect(resolveSubtitleStyle(undefined, undefined)).toEqual(BUILTIN_SUBTITLE_STYLE);
    expect(resolveSubtitleStyle(videoDefault, undefined)).toEqual({
      maxWidth: 0.7,
      color: '#FFFFFF',
      background: '#000000',
      backgroundOpacity: 0.5,
      backgroundRadius: 0,
    });
    // 这条字幕只改了背景：宽度、不透明度仍跟随本视频默认。
    expect(resolveSubtitleStyle(videoDefault, { background: '#1a3b8f' })).toEqual({
      maxWidth: 0.7,
      color: '#FFFFFF',
      background: '#1A3B8F',
      backgroundOpacity: 0.5,
      backgroundRadius: 0,
    });
    // 单条字幕可以去掉默认背景。
    expect(resolveSubtitleStyle(videoDefault, { background: 'none' }).background).toBe('none');
  });

  test('normalizing drops invalid fields, clamps ranges and returns undefined when empty', () => {
    expect(normalizeSubtitleStyle({ maxWidth: 2, color: 'red', backgroundOpacity: 0 })).toEqual({
      maxWidth: 1,
      backgroundOpacity: 0.1,
    });
    expect(normalizeSubtitleStyle({ backgroundRadius: 1.5 })).toEqual({ backgroundRadius: 1 });
    expect(normalizeSubtitleStyle({ color: 'nope' })).toBeUndefined();
    expect(normalizeSubtitleStyle(undefined)).toBeUndefined();
  });

  test('background css carries the opacity in the alpha channel', () => {
    expect(
      subtitleBackgroundCss({
        ...BUILTIN_SUBTITLE_STYLE,
        background: '#000000',
        backgroundOpacity: 0.5,
      }),
    ).toBe('#00000080');
    expect(subtitleBackgroundCss(BUILTIN_SUBTITLE_STYLE)).toBeUndefined();
  });
});

describe('buildAss subtitle styles', () => {
  test('without settings the Default style matches the old white outlined look', () => {
    const ass = buildAss([{ id: 'a', startUs: 0, endUs: 1_000_000, text: 'Hi' }], frame);
    expect(ass).toContain(
      'Style: Default,Arial,65,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,0,2,115,115,65,1',
    );
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Hi');
  });

  test('the video default and each distinct override get their own style', () => {
    const ass = buildAss(
      [
        { id: 'a', startUs: 0, endUs: 1_000_000, text: 'Plain' },
        {
          id: 'b',
          startUs: 1_000_000,
          endUs: 2_000_000,
          text: 'Boxed',
          style: { background: '#FF0000', backgroundOpacity: 1 },
        },
        {
          id: 'c',
          startUs: 2_000_000,
          endUs: 3_000_000,
          text: 'Same box',
          style: { background: '#ff0000', backgroundOpacity: 1 },
        },
      ],
      frame,
      [],
      { maxWidth: 0.5, color: '#FFE14D' },
    );
    // 默认：黄字、宽度 50%（左右各留 480）、无背景。
    expect(ass).toContain(
      'Style: Default,Arial,65,&H004DE1FF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,0,2,480,480,65,1',
    );
    // 带背景：BorderStyle=4，背景色写在 BackColour，Shadow 作为框内边距。
    expect(ass).toContain(
      'Style: Subtitle2,Arial,65,&H004DE1FF,&H00FFFFFF,&H00000000,&H000000FF,-1,0,0,0,100,100,0,0,4,5,16,2,480,480,65,1',
    );
    expect(ass).not.toContain('Subtitle3');
    expect(ass).toContain(',Default,,0,0,0,,Plain');
    expect(ass).toContain(',Subtitle2,,0,0,0,,Boxed');
    expect(ass).toContain(',Subtitle2,,0,0,0,,Same box');
  });
});

describe('buildAss with measured layouts', () => {
  const subtitle = { id: 'a', startUs: 0, endUs: 1_000_000, text: 'When you make a mistake' };
  const layouts = { a: { rows: ['When you make', 'a mistake'], width: 500 } };

  test('rows are written as measured, without libass wrapping', () => {
    const ass = buildAss([subtitle], frame, [], undefined, layouts);
    expect(ass).toContain(',Default,,0,0,0,,{\\q2}When you make\\Na mistake');
    // 没有背景时不画框。
    expect(ass).not.toContain('\\p1}');
  });

  test('the background is drawn as a box around the widest row, rounded when asked', () => {
    const ass = buildAss(
      [subtitle],
      frame,
      [],
      { background: '#000000', backgroundOpacity: 0.5, backgroundRadius: 1 },
      layouts,
    );
    const drawing = ass.split('\n').find((line) => line.includes('\\p1}'))!;
    // 框宽 = 最宽一行 500 + 两侧内边距 16；高 = 两行 × 字号 65 + 上下内边距；
    // 底边在字幕底边距（1080 - 65）下面 16；圆角 = 单行框高 97 的一半。
    expect(drawing).toMatch(/^Dialogue: 0,0:00:00\.00,0:00:01\.00,Subtitle2,/);
    // 不透明度 0.5 → 128，ASS 透明度写作 255 - 128 = 0x7F。
    expect(drawing).toContain('\\an2\\pos(960,1031)\\1c&H000000&\\1a&H7F&');
    expect(drawing).toContain('m 48.5 0 l 483.5 0');
    expect(drawing).toContain('l 532 113.5');
    // 文字层在框上面，用一个不带背景框的样式（BorderStyle 1）。
    expect(ass).toContain(
      'Dialogue: 1,0:00:00.00,0:00:01.00,Subtitle2,,0,0,0,,{\\q2}When you make\\Na mistake',
    );
    expect(ass).toMatch(
      /Style: Subtitle2,Arial,65,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,/,
    );
  });

  test('without a layout the old libass box is used', () => {
    const ass = buildAss([subtitle], frame, [], { background: '#000000', backgroundRadius: 1 });
    expect(ass).toContain(',0,0,4,5,16,2,');
    expect(ass).toContain(',Default,,0,0,0,,When you make a mistake');
  });
});
