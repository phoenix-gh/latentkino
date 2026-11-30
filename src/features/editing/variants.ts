import { CANVAS_RATIOS, DEFAULT_CANVAS, storedCanvas, type OutputCanvas } from './output-canvas';
import type {
  EditDocument,
  EditGraphicLayout,
  EditSubtitleLayoutOverride,
  EditVariant,
} from './types';

export type VariantRatio = Exclude<(typeof CANVAS_RATIOS)[number], 'source'>;

export const VARIANT_RATIOS = CANVAS_RATIOS.filter(
  (ratio): ratio is VariantRatio => ratio !== 'source',
);

/** 返回画布设置对应的版式名称（如 16:9、9:16）。 */
export function variantRatioLabel(specAspectRatio: string, canvas?: Pick<OutputCanvas, 'ratio'>) {
  if (!canvas || canvas.ratio === 'source') return specAspectRatio;
  return canvas.ratio;
}

/** 从当前文档的顶层状态提取某个版式的画布、字幕样式与图文位置覆写。 */
export function captureVariantLayout(
  doc: Pick<
    EditDocument,
    | 'spec'
    | 'canvas'
    | 'subtitleStyle'
    | 'translationTrack'
    | 'subtitles'
    | 'graphics'
    | 'hiddenTracks'
  >,
  base: Pick<EditVariant, 'id' | 'name'>,
): EditVariant {
  const subtitleOverrides: EditSubtitleLayoutOverride[] = [];
  for (const subtitle of doc.subtitles ?? []) {
    if (subtitle.style) {
      subtitleOverrides.push({ id: subtitle.id, style: subtitle.style });
    }
  }
  const graphicLayouts: EditGraphicLayout[] = [];
  for (const graphic of doc.graphics ?? []) {
    graphicLayouts.push({
      id: graphic.id,
      ...(graphic.position !== undefined ? { position: graphic.position } : {}),
      ...(graphic.center !== undefined ? { center: graphic.center } : {}),
      ...(graphic.scale !== undefined ? { scale: graphic.scale } : {}),
      ...(graphic.canvasScale !== undefined ? { canvasScale: graphic.canvasScale } : {}),
    });
  }
  const canvas = storedCanvas(doc.canvas);
  const variant: EditVariant = {
    id: base.id,
    name: base.name,
  };
  if (canvas) variant.canvas = canvas;
  if (doc.subtitleStyle) variant.subtitleStyle = doc.subtitleStyle;
  if (doc.translationTrack?.style) variant.translationStyle = doc.translationTrack.style;
  if (subtitleOverrides.length) variant.subtitleOverrides = subtitleOverrides;
  if (graphicLayouts.length) variant.graphicLayouts = graphicLayouts;
  if (doc.hiddenTracks?.length) variant.hiddenTracks = [...new Set(doc.hiddenTracks)];
  return variant;
}

/** 把当前文档正在编辑的版式状态回写到 variants 列表中，并清理已删除字幕/图文的残留覆写。 */
export function syncActiveVariant<T extends EditDocument>(doc: T): T {
  const variants = doc.variants;
  if (!variants?.length) return doc;
  const activeId = variants.some((item) => item.id === doc.activeVariantId)
    ? doc.activeVariantId!
    : variants[0].id;
  const subtitleIds = new Set((doc.subtitles ?? []).map((item) => item.id));
  const graphicIds = new Set((doc.graphics ?? []).map((item) => item.id));
  const nextVariants = variants.map((variant) => {
    if (variant.id === activeId) {
      return captureVariantLayout(doc, variant);
    }
    const subtitleOverrides = variant.subtitleOverrides?.filter((item) => subtitleIds.has(item.id));
    const graphicLayouts = variant.graphicLayouts?.filter((item) => graphicIds.has(item.id));
    return {
      ...variant,
      ...(subtitleOverrides?.length ? { subtitleOverrides } : { subtitleOverrides: undefined }),
      ...(graphicLayouts?.length ? { graphicLayouts } : { graphicLayouts: undefined }),
    };
  });
  return {
    ...doc,
    activeVariantId: activeId,
    variants: nextVariants.map(compactVariant),
  };
}

/** 切换到指定版式：先保存当前版式的排版，再把目标版式的画布、字幕样式和图文位置应用到顶层文档。 */
export function applyVariant<T extends EditDocument>(doc: T, targetVariantId: string): T {
  const synced = syncActiveVariant(doc);
  return applyVariantWithoutSync(synced, targetVariantId);
}

function applyVariantWithoutSync<T extends EditDocument>(doc: T, targetVariantId: string): T {
  const variants = doc.variants;
  if (!variants?.length) return doc;
  const target = variants.find((item) => item.id === targetVariantId);
  if (!target) return doc;

  const overrideBySubtitleId = new Map(
    (target.subtitleOverrides ?? []).map((item) => [item.id, item.style]),
  );
  const layoutByGraphicId = new Map((target.graphicLayouts ?? []).map((item) => [item.id, item]));

  const subtitles = doc.subtitles?.map((subtitle) => {
    const override = overrideBySubtitleId.get(subtitle.id);
    if (override) return { ...subtitle, style: override };
    const { style: _removed, ...rest } = subtitle;
    return rest;
  });

  const graphics = doc.graphics?.map((graphic) => {
    const layout = layoutByGraphicId.get(graphic.id);
    if (!layout) return graphic;
    const {
      position: _prevPosition,
      center: _prevCenter,
      scale: _prevScale,
      canvasScale: _prevCanvasScale,
      ...restGraphic
    } = graphic;
    return {
      ...restGraphic,
      ...(layout.position !== undefined ? { position: layout.position } : {}),
      ...(layout.center !== undefined ? { center: layout.center } : {}),
      ...(layout.scale !== undefined ? { scale: layout.scale } : {}),
      ...(layout.canvasScale !== undefined ? { canvasScale: layout.canvasScale } : {}),
    };
  });

  const translationTrack = doc.translationTrack
    ? {
        language: doc.translationTrack.language,
        ...(target.translationStyle ? { style: target.translationStyle } : {}),
      }
    : undefined;

  return {
    ...doc,
    activeVariantId: target.id,
    canvas: storedCanvas(target.canvas),
    subtitleStyle: target.subtitleStyle,
    ...(target.hiddenTracks?.length
      ? { hiddenTracks: target.hiddenTracks }
      : { hiddenTracks: undefined }),
    ...(translationTrack ? { translationTrack } : {}),
    ...(subtitles ? { subtitles } : {}),
    ...(graphics ? { graphics } : {}),
  };
}

/** 新增一个版式并切换过去；若此前是单版式工程，会先为当前版式建档。 */
export function addVariant<T extends EditDocument>(doc: T, ratio: VariantRatio, newId: string): T {
  const existingVariants = doc.variants?.length
    ? syncActiveVariant(doc).variants!
    : [
        captureVariantLayout(doc, {
          id: 'default',
          name: variantRatioLabel(doc.spec.aspectRatio, doc.canvas),
        }),
      ];
  const baseDoc: T = doc.variants?.length
    ? syncActiveVariant(doc)
    : { ...doc, activeVariantId: existingVariants[0].id, variants: existingVariants };

  const currentSnapshot = captureVariantLayout(baseDoc, { id: newId, name: ratio });
  const nextCanvas =
    ratio === baseDoc.spec.aspectRatio ? undefined : storedCanvas({ ...DEFAULT_CANVAS, ratio });
  const addedVariant: EditVariant = compactVariant({
    ...currentSnapshot,
    id: newId,
    name: ratio,
    canvas: nextCanvas,
  });

  const withAdded: T = {
    ...baseDoc,
    variants: [...existingVariants, addedVariant],
  };
  return applyVariant(withAdded, newId);
}

/** 删除一个版式；若删除后只剩 1 个版式，则自动收起为单版式工程形态。 */
export function removeVariant<T extends EditDocument>(doc: T, variantId: string): T {
  const synced = syncActiveVariant(doc);
  const variants = synced.variants;
  if (!variants || variants.length <= 1) return synced;
  const remaining = variants.filter((item) => item.id !== variantId);
  if (remaining.length === variants.length) return synced;

  const nextActiveId =
    synced.activeVariantId === variantId ? remaining[0].id : synced.activeVariantId!;
  const applied = applyVariantWithoutSync({ ...synced, variants: remaining }, nextActiveId);
  if (remaining.length === 1) {
    const { variants: _v, activeVariantId: _a, ...singleDoc } = applied;
    return singleDoc as T;
  }
  return applied;
}

/** 生成用于渲染和计算输出签名的独立版式文档（去掉 variants 列表，使各版式缓存互不干扰）。 */
export function variantDocumentForRender<T extends EditDocument>(doc: T, variantId?: string): T {
  const targetDoc =
    variantId && doc.variants?.some((item) => item.id === variantId)
      ? applyVariant(doc, variantId)
      : doc;
  const { variants: _v, activeVariantId: _a, ...clean } = targetDoc;
  return clean as T;
}

function compactVariant(variant: EditVariant): EditVariant {
  const next: EditVariant = { id: variant.id, name: variant.name };
  if (variant.canvas) next.canvas = variant.canvas;
  if (variant.subtitleStyle) next.subtitleStyle = variant.subtitleStyle;
  if (variant.translationStyle) next.translationStyle = variant.translationStyle;
  if (variant.subtitleOverrides?.length) next.subtitleOverrides = variant.subtitleOverrides;
  if (variant.graphicLayouts?.length) next.graphicLayouts = variant.graphicLayouts;
  if (variant.hiddenTracks?.length) next.hiddenTracks = variant.hiddenTracks;
  return next;
}
