/**
 * 封面编辑操作：改属性（系列元素写本集覆盖）、复制、删除、隐藏、排序、组合、
 * 设为系列默认、移到系列、复制到本集、从系列删除。
 */
import { describe, expect, test } from 'vitest';
import {
  newTextElement,
  resolveCoverElements,
  type CoverTemplate,
  type CoverTextElement,
  type VideoCover,
} from '../../src/shared/cover';
import {
  addEpisodeElement,
  copyToEpisode,
  deleteFromSeries,
  duplicateElements,
  groupElements,
  hideSeriesElements,
  moveElementTo,
  moveToSeries,
  patchElement,
  removeEpisodeElements,
  removeOrHideEpisodeElements,
  reorderElement,
  resetOverrides,
  saveAsSeriesDefault,
  ungroupElements,
  type EditorDocs,
} from '../../src/features/cover/cover-editor-state';

function text(id: string, extra: Partial<CoverTextElement> = {}): CoverTextElement {
  return {
    ...newTextElement({ text: id.toUpperCase(), font: 'Arial Black' }),
    id,
    name: id,
    ...extra,
  };
}

function docs(cover: Partial<VideoCover> = {}, template: Partial<CoverTemplate> = {}): EditorDocs {
  return {
    template: {
      defaultFont: 'Arial Black',
      defaultLayout: 'bottom',
      imageStyle: '',
      sampleFileIds: [],
      elements: [text('brand', { role: 'brand' }), text('logo')],
      ...template,
    },
    cover: {
      scene: '',
      characterNames: [],
      headlines: [],
      headline: { text: 'HI', emphasis: [] },
      layout: 'bottom',
      elements: [text('headline', { role: 'headline' }), text('ep')],
      ...cover,
    },
  };
}

const ids = (state: EditorDocs) =>
  resolveCoverElements(state.template, state.cover).map((item) => item.element.id);

describe('封面编辑操作', () => {
  test('改系列元素写进本集覆盖', () => {
    const state = docs();
    const cover = patchElement(state, 'brand', { x: 0.2 });
    expect(cover.overrides?.brand?.x).toBe(0.2);
    expect(state.template.elements![0].x).toBe(0.5);
  });

  test('改本集元素直接改', () => {
    const state = docs();
    const element = state.cover.elements![0] as CoverTextElement;
    const cover = patchElement(state, 'headline', { style: { ...element.style, fontSize: 120 } });
    expect((cover.elements![0] as CoverTextElement).style.fontSize).toBe(120);
    expect(cover.overrides).toBeUndefined();
  });

  test('添加的元素放本集最上层', () => {
    const state = docs();
    const cover = addEpisodeElement(state.cover, text('new'));
    expect(cover.elements!.at(-1)!.id).toBe('new');
  });

  test('复制元素进本集并错开位置', () => {
    const state = docs();
    const { cover, newIds } = duplicateElements(state, ['brand']);
    const copy = cover.elements!.find((element) => element.id === newIds[0])!;
    expect(copy.x).toBeCloseTo(0.52);
    expect(copy.name.endsWith('副本')).toBe(true);
    expect(copy.id).not.toBe('brand');
  });

  test('删除本集元素同时移出组合', () => {
    const three = removeEpisodeElements(
      docs({ elements: [text('a'), text('b'), text('c')], groups: [['a', 'b', 'c']] }).cover,
      ['a'],
    );
    expect(three.groups).toEqual([['b', 'c']]);
    const two = removeEpisodeElements(
      docs({ elements: [text('a'), text('b')], groups: [['a', 'b']] }).cover,
      ['a'],
    );
    expect(two.groups).toEqual([]);
  });

  test('本集隐藏系列元素', () => {
    const cover = hideSeriesElements(docs().cover, ['logo']);
    expect(cover.overrides?.logo?.hidden).toBe(true);
  });

  test('上下移只在本层内', () => {
    const state = docs();
    expect(ids(reorderElement(state, 'ep', 'up'))).toEqual(ids(state));
    const moved = reorderElement(state, 'brand', 'up');
    expect(moved.template.elements!.map((element) => element.id)).toEqual(['logo', 'brand']);
    const down = reorderElement(state, 'ep', 'down');
    expect(down.cover.elements!.map((element) => element.id)).toEqual(['ep', 'headline']);
  });

  test('拖动排序夹回本层范围', () => {
    const state = docs();
    const moved = moveElementTo(state, 'headline', 99);
    expect(moved.cover.elements!.map((element) => element.id)).toEqual(['ep', 'headline']);
    expect(moved.template.elements!.map((element) => element.id)).toEqual(['brand', 'logo']);
  });

  test('复位清除本集覆盖', () => {
    const cover = resetOverrides(
      docs({ overrides: { brand: { x: 0.1 }, logo: { x: 0.2 } } }).cover,
      ['brand'],
    );
    expect(cover.overrides).toEqual({ logo: { x: 0.2 } });
  });

  test('组合与取消组合', () => {
    const state = docs();
    const grouped = groupElements(state, ['brand', 'headline']);
    expect(grouped.groups).toEqual([['brand', 'headline']]);
    const ungrouped = ungroupElements({ ...state, cover: grouped }, ['brand', 'headline']);
    expect(ungrouped.groups).toEqual([]);
  });

  test('设为系列默认', () => {
    const state = docs({ overrides: { brand: { x: 0.3 } }, groups: [['brand', 'headline']] });
    const next = saveAsSeriesDefault(state, ['brand']);
    expect(next.template.elements![0].x).toBe(0.3);
    expect(next.cover.overrides?.brand).toBeUndefined();
    expect(next.cover.groups).toBeUndefined();
    expect(next.template.groups).toEqual([['brand', 'headline']]);
  });

  test('本集标题不能移到系列', () => {
    const next = moveToSeries(docs(), ['headline']);
    expect(next.template.elements!.map((element) => element.id)).not.toContain('headline');
    expect(next.cover.elements!.map((element) => element.id)).toContain('headline');
  });

  test('本集元素移到系列', () => {
    const next = moveToSeries(docs(), ['ep']);
    expect(next.template.elements!.at(-1)!.id).toBe('ep');
    expect(next.cover.elements!.map((element) => element.id)).not.toContain('ep');
  });

  test('复制到本集并隐藏原系列元素', () => {
    const state = docs({ overrides: { brand: { x: 0.4 } } });
    const cover = copyToEpisode(state, ['brand']);
    const copy = cover.elements!.at(-1)!;
    expect(copy.id).not.toBe('brand');
    expect(copy.x).toBe(0.4);
    expect(cover.overrides?.brand?.hidden).toBe(true);
  });

  test('从系列删除清掉本集覆盖', () => {
    const next = deleteFromSeries(docs({ overrides: { logo: { x: 0.1 } } }), ['logo']);
    expect(next.template.elements!.map((element) => element.id)).toEqual(['brand']);
    expect(next.cover.overrides?.logo).toBeUndefined();
  });
});

describe('审查修复', () => {
  test('数值超出范围时夹回，保存不会被拒', () => {
    const state = docs();
    const cover = patchElement(state, 'ep', { scaleX: 20, scaleY: 0.01, maxWidth: 0.001 });
    const element = cover.elements!.find((item) => item.id === 'ep') as CoverTextElement;
    expect(element.scaleX).toBe(8);
    expect(element.scaleY).toBe(0.1);
    expect(element.maxWidth).toBe(0.02);
    const series = patchElement(state, 'brand', { scaleX: 20 });
    expect(series.overrides?.brand?.scaleX).toBe(8);
  });

  test('删除含系列元素的选择时本集标题只隐藏不删除', () => {
    const state = docs();
    const cover = removeOrHideEpisodeElements(state.cover, ['headline', 'ep']);
    expect(cover.elements!.map((element) => element.id)).toEqual(['headline']);
    expect(cover.elements![0].hidden).toBe(true);
  });

  test('清除系列元素的最大宽度和底块在保存后仍然生效', () => {
    const state = docs(
      {},
      {
        elements: [
          text('brand', {
            role: 'brand',
            maxWidth: 0.76,
            background: { fill: '#000', radius: 1, padding: 1 },
          }),
        ],
      },
    );
    const cover = patchElement(state, 'brand', { maxWidth: undefined, background: undefined });
    const reloaded = JSON.parse(JSON.stringify(cover)) as VideoCover;
    const brand = resolveCoverElements(state.template, reloaded)[0].element as CoverTextElement;
    expect(brand.maxWidth).toBeUndefined();
    expect(brand.background).toBeUndefined();
  });

  test('取消隐藏后不留空覆盖', () => {
    const state = docs({ overrides: { logo: { hidden: true } } });
    const cover = patchElement(state, 'logo', { hidden: undefined });
    expect(cover.overrides?.logo).toBeUndefined();
  });
});
