import { expect, test } from 'vitest';
import { DEFAULT_SPEC } from '../../src/shared/domain';
import { editContent, type EditDocument } from '../../src/features/editing/types';
import {
  addVariant,
  applyVariant,
  removeVariant,
  syncActiveVariant,
  variantDocumentForRender,
} from '../../src/features/editing/variants';

function makeDoc(): EditDocument {
  return {
    id: 'edit-1',
    videoId: 'video-1',
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    spec: DEFAULT_SPEC,
    clips: [
      {
        id: 'clip-1',
        sourceId: 'source-1',
        track: 'video',
        inUs: 0,
        outUs: 2_000_000,
        startUs: 0,
        volume: 1,
      },
    ],
    sourceSignature: 'sig-1',
    subtitleStyle: { maxWidth: 0.88, positionY: 0.9 },
    subtitles: [
      {
        id: 'sub-1',
        startUs: 0,
        endUs: 1_000_000,
        text: 'Hello',
      },
    ],
    graphics: [
      {
        id: 'gfx-1',
        track: 1,
        startUs: 0,
        endUs: 1_000_000,
        template: 'title',
        lines: [{ id: 'line-1', text: 'Title', atUs: 0 }],
        center: { x: 0.2, y: 0.2 },
        scale: 0.3,
      },
    ],
  };
}

test('新增 9:16 版式后，两个版式独立保存画布、字幕样式与图文位置，并共享时间轴', () => {
  const base = makeDoc();
  const baseContent = editContent(base);

  const withPortrait = addVariant(base, '9:16', 'v-portrait');
  expect(withPortrait.variants).toHaveLength(2);
  expect(withPortrait.activeVariantId).toBe('v-portrait');
  expect(withPortrait.canvas).toEqual({ ratio: '9:16', scale: 1, x: 0.5, y: 0.5 });

  // 在 9:16 版式下调整字幕宽度、位置、图文坐标与隐藏轨道
  const editedPortrait: EditDocument = {
    ...withPortrait,
    canvas: { ratio: '9:16', scale: 1.8, x: 0.25, y: 0.5 },
    subtitleStyle: { maxWidth: 0.72, positionY: 0.78 },
    graphics: withPortrait.graphics?.map((g) => ({ ...g, center: { x: 0.5, y: 0.35 } })),
    hiddenTracks: ['video2', 'subtitle'],
  };

  // 切回 16:9，原有排版与轨道可视状态保持不变
  const backToLandscape = applyVariant(editedPortrait, 'default');
  expect(backToLandscape.activeVariantId).toBe('default');
  expect(backToLandscape.canvas).toBeUndefined();
  expect(backToLandscape.subtitleStyle).toEqual({ maxWidth: 0.88, positionY: 0.9 });
  expect(backToLandscape.graphics?.[0]?.center).toEqual({ x: 0.2, y: 0.2 });
  expect(backToLandscape.hiddenTracks).toBeUndefined();

  // 再切回 9:16，竖屏排版与隐藏轨道完好保留
  const backToPortrait = applyVariant(backToLandscape, 'v-portrait');
  expect(backToPortrait.canvas).toEqual({ ratio: '9:16', scale: 1.8, x: 0.25, y: 0.5 });
  expect(backToPortrait.subtitleStyle).toEqual({ maxWidth: 0.72, positionY: 0.78 });
  expect(backToPortrait.graphics?.[0]?.center).toEqual({ x: 0.5, y: 0.35 });
  expect(backToPortrait.hiddenTracks).toEqual(['video2', 'subtitle']);

  // 删除一个版式后只剩 1 个时，收起为单版式工程，且保留剩余版式布局
  const collapsed = removeVariant(backToPortrait, 'v-portrait');
  expect(collapsed.variants).toBeUndefined();
  expect(collapsed.activeVariantId).toBeUndefined();
  expect(editContent(collapsed)).toBe(baseContent);
});

test('syncActiveVariant 清理已删除图文和字幕的残留覆写，variantDocumentForRender 生成独立签名', () => {
  const withPortrait = addVariant(makeDoc(), '9:16', 'v-portrait');
  const edited: EditDocument = {
    ...withPortrait,
    subtitles: [],
    graphics: [],
  };
  const synced = syncActiveVariant(edited);
  expect(
    synced.variants?.every((v) => !v.graphicLayouts?.length && !v.subtitleOverrides?.length),
  ).toBe(true);

  const landscapeRender = variantDocumentForRender(withPortrait, 'default');
  const portraitRender = variantDocumentForRender(withPortrait, 'v-portrait');
  expect(landscapeRender.variants).toBeUndefined();
  expect(portraitRender.canvas?.ratio).toBe('9:16');
  expect(editContent(landscapeRender)).not.toBe(editContent(portraitRender));
});
