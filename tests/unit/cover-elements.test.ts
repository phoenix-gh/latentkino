/**
 * 封面元素：系列元素与本集元素的合并、本集覆盖与隐藏、组合清理、数值范围与保存校验。
 */
import { describe, expect, test } from 'vitest';
import {
  clampElement,
  coverElementSchema,
  coverGroups,
  newImageElement,
  newTextElement,
  resolveCoverElements,
  type CoverTemplate,
  type CoverTextElement,
  type VideoCover,
} from '../../src/shared/cover';

function text(id: string, extra: Partial<CoverTextElement> = {}): CoverTextElement {
  return {
    ...newTextElement({ text: id.toUpperCase(), font: 'Arial Black' }),
    id,
    name: id,
    ...extra,
  };
}

function docs(cover: Partial<VideoCover> = {}): { template: CoverTemplate; cover: VideoCover } {
  return {
    template: {
      defaultFont: 'Arial Black',
      defaultLayout: 'bottom',
      imageStyle: '',
      sampleFileIds: [],
      elements: [text('brand', { role: 'brand' }), text('logo')],
    },
    cover: {
      scene: '',
      characterNames: [],
      headlines: [],
      headline: { text: 'HI', emphasis: [] },
      layout: 'bottom',
      elements: [text('headline', { role: 'headline' })],
      ...cover,
    },
  };
}

describe('封面元素', () => {
  test('resolve 系列在下本集在上并应用本集覆盖', () => {
    const { template, cover } = docs({ overrides: { brand: { x: 0.3 } } });
    const resolved = resolveCoverElements(template, cover);
    expect(resolved.map((item) => item.element.id)).toEqual(['brand', 'logo', 'headline']);
    expect(resolved[0].element.x).toBe(0.3);
    expect(resolved[0].overridden).toBe(true);
    expect(resolved[0].scope).toBe('series');
    expect(resolved[2].scope).toBe('episode');
  });

  test('resolve 本集隐藏的系列元素不出现', () => {
    const { template, cover } = docs({ overrides: { logo: { hidden: true } } });
    expect(resolveCoverElements(template, cover).map((item) => item.element.id)).toEqual([
      'brand',
      'headline',
    ]);
  });

  test('resolve 忽略指向已删除系列元素的覆盖和组合', () => {
    const { template, cover } = docs({
      overrides: { gone: { x: 0.1 } },
      groups: [
        ['gone', 'brand'],
        ['brand', 'headline'],
      ],
    });
    const resolved = resolveCoverElements(template, cover);
    expect(resolved.map((item) => item.element.id)).not.toContain('gone');
    const ids = resolved.map((item) => item.element.id);
    expect(coverGroups(template, cover, ids)).toEqual([['brand', 'headline']]);
  });

  test('clampElement 把越界数值夹回范围', () => {
    const element = clampElement({
      ...text('a'),
      scaleX: 0,
      skewX: 90,
      style: { ...text('a').style, fontSize: 1000 },
    });
    expect(element.style.fontSize).toBe(400);
    expect(element.scaleX).toBe(0.1);
    expect(element.skewX).toBe(60);
    const image = clampElement({ ...newImageElement({ fileId: 'f', name: 'logo' }), opacity: 2 });
    expect(image.opacity).toBe(1);
  });

  test('schema 拒绝越界', () => {
    const element = text('a');
    expect(coverElementSchema.safeParse(element).success).toBe(true);
    expect(
      coverElementSchema.safeParse({ ...element, style: { ...element.style, fontSize: 1000 } })
        .success,
    ).toBe(false);
  });

  test('newImageElement 默认放中央、宽为画面高 0.3', () => {
    const image = newImageElement({ fileId: 'f', name: 'logo' });
    expect(image).toMatchObject({ kind: 'image', x: 0.5, y: 0.5, width: 0.3, opacity: 1 });
  });
});
