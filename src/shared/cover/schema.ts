/**
 * 保存时的结构校验：后台只接受合法的元素数据，数值在 COVER_LIMITS 范围内。
 * 旧版字段原样放行（passthrough），由迁移读取。
 */
import { z } from 'zod';
import { COVER_LIMITS } from './elements';

const range = ([min, max]: readonly [number, number]) => z.number().finite().min(min).max(max);

const elementBase = {
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  hidden: z.boolean().optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  rotation: z.number().finite(),
  scaleX: range(COVER_LIMITS.scale),
  scaleY: range(COVER_LIMITS.scale),
  skewX: range(COVER_LIMITS.skew),
  skewY: range(COVER_LIMITS.skew),
};

const textStyleSchema = z.object({
  font: z.string().min(1).max(200),
  fontFileId: z.string().optional(),
  fontSize: range(COVER_LIMITS.fontSize),
  fill: z.string().max(50),
  stroke: z.string().max(50),
  strokeWidth: z.number().finite().min(0).max(1),
  shadow: z.boolean(),
  align: z.enum(['left', 'center', 'right']),
  lineHeight: z.number().finite().min(0.5).max(3),
});

const scrimSchema = z
  .object({
    position: z.enum(['none', 'top', 'bottom', 'both']),
    strength: z.number().finite().min(0).max(1),
    coverage: z.number().finite().min(0.15).max(0.7).optional(),
  })
  .strict();

const textBackgroundSchema = z.object({
  fill: z.string().max(50),
  opacity: z.number().finite().min(0).max(1).optional(),
  borderColor: z.string().max(50).optional(),
  borderWidth: z.number().finite().min(0).max(40).optional(),
  radius: z.number().finite().min(0).max(1000),
  padding: z.number().finite().min(0).max(1000),
  paddingX: z.number().finite().min(0).max(1000).optional(),
  minWidth: z.number().finite().min(0).max(4000).optional(),
  minHeight: z.number().finite().min(0).max(4000).optional(),
});

const textElementSchema = z.object({
  ...elementBase,
  kind: z.literal('text'),
  text: z.string().max(2000),
  style: textStyleSchema,
  background: textBackgroundSchema.optional(),
  maxWidth: z.number().finite().min(0.02).max(2).optional(),
  role: z.enum(['brand', 'subtitle', 'badge', 'headline']).optional(),
  emphasisFill: z.string().max(50).optional(),
});

const imageElementSchema = z.object({
  ...elementBase,
  kind: z.literal('image'),
  fileId: z.string().min(1),
  width: z.number().finite().min(0.01).max(5),
  opacity: range(COVER_LIMITS.opacity),
});

export const coverElementSchema = z.discriminatedUnion('kind', [
  textElementSchema,
  imageElementSchema,
]);

/** 本集覆盖：任意元素属性的部分值，范围同元素。 */
const coverElementPatchSchema = z
  .object({
    ...Object.fromEntries(
      Object.entries(elementBase)
        .filter(([key]) => key !== 'id')
        .map(([key, schema]) => [key, schema.nullable().optional()]),
    ),
    text: z.string().max(2000).nullable().optional(),
    style: textStyleSchema.nullable().optional(),
    background: textElementSchema.shape.background.nullable(),
    maxWidth: textElementSchema.shape.maxWidth.nullable(),
    emphasisFill: textElementSchema.shape.emphasisFill.nullable(),
    fileId: z.string().min(1).nullable().optional(),
    width: imageElementSchema.shape.width.nullable().optional(),
    opacity: imageElementSchema.shape.opacity.nullable().optional(),
  })
  .strict();

const groupsSchema = z.array(z.array(z.string()).max(50)).max(50);

const scenesByLayoutSchema = z
  .object({
    bottom: z.string().optional(),
    left: z.string().optional(),
    right: z.string().optional(),
    top: z.string().optional(),
  })
  .strict();

const headlineSchema = z.object({ text: z.string(), emphasis: z.array(z.number()) });

const portraitVariantSchema = z
  .object({
    scene: z.string(),
    scenesByLayout: scenesByLayoutSchema.optional(),
    characterNames: z.array(z.string()),
    headlines: z.array(headlineSchema),
    headline: headlineSchema,
    layout: z.enum(['bottom', 'left', 'right', 'top']),
    elements: z.array(coverElementSchema).max(200).optional(),
    overrides: z.record(z.string(), coverElementPatchSchema).optional(),
    groups: groupsSchema.optional(),
    scrim: scrimSchema.optional(),
  })
  .strict();

const aspectRatioSchema = z.enum(['16:9', '4:3', '3:4', '9:16']);
const platformIdSchema = z.enum(['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'douyin']);
const designStyleSchema = z.enum(['poster', 'impact', 'minimal']);

const posterTextsSchema = z
  .object({
    brand: z.string().max(200).optional(),
    subtitle: z.string().max(200).optional(),
    badge: z.string().max(100).optional(),
    headline: z.string().max(300),
    emphasis: z.string().max(100).optional(),
  })
  .strict();

const coverReferenceImageSchema = z
  .object({
    id: z.string().min(1),
    fileId: z.string().min(1),
    name: z.string().max(200),
  })
  .strict();

const platformPlanSchema = z
  .object({
    aspectRatio: aspectRatioSchema,
    style: designStyleSchema,
    scene: z.string(),
    scenesByLayout: scenesByLayoutSchema.optional(),
    characterNames: z.array(z.string()),
    referenceAssetVersionIds: z.array(z.string().min(1)).max(12).optional(),
    referenceImages: z.array(coverReferenceImageSchema).max(12).optional(),
    presetId: z.string().max(60).optional(),
    imagePrompt: z.string().max(12000).optional(),
    userInstruction: z.string().max(1000).optional(),
    posterTexts: posterTextsSchema.optional(),
    visualStyle: z.string().max(1000).optional(),
    useSampleReference: z.boolean().optional(),
    headlines: z.array(headlineSchema),
    headline: headlineSchema,
    layout: z.enum(['bottom', 'left', 'right', 'top']),
    elements: z.array(coverElementSchema).max(200).optional(),
    overrides: z.record(z.string(), coverElementPatchSchema).optional(),
    groups: groupsSchema.optional(),
    scrim: scrimSchema.optional(),
    publishTitle: z.string().max(500),
    publishDescription: z.string().max(10000),
    assetId: z.string().optional(),
    backgroundVersionId: z.string().optional(),
    adoptedFileId: z.string().optional(),
    adoptedFileIdsByRatio: z.partialRecord(aspectRatioSchema, z.string()).optional(),
  })
  .strict();

export const videoCoverInputSchema = z
  .object({
    scene: z.string(),
    scenesByLayout: scenesByLayoutSchema.optional(),
    characterNames: z.array(z.string()),
    headlines: z.array(headlineSchema),
    headline: headlineSchema,
    layout: z.enum(['bottom', 'left', 'right', 'top']),
    elements: z.array(coverElementSchema).max(200).optional(),
    overrides: z.record(z.string(), coverElementPatchSchema).optional(),
    groups: groupsSchema.optional(),
    scrim: scrimSchema.optional(),
    platforms: z.record(platformIdSchema, platformPlanSchema.optional()).optional(),
    portrait: portraitVariantSchema.optional(),
  })
  .passthrough();

const designPresetSchema = z
  .object({
    id: z.string().min(1).max(60),
    name: z.string().min(1).max(60),
    description: z.string().max(300).optional(),
    prompt: z.string().max(4000),
  })
  .strict();

export const coverTemplateInputSchema = z
  .object({
    elements: z.array(coverElementSchema).max(200).optional(),
    groups: groupsSchema.optional(),
    defaultFont: z.string().max(200).optional(),
    defaultLayout: z.enum(['bottom', 'left', 'right', 'top']),
    imageStyle: z.string(),
    sampleFileIds: z.array(z.string()),
    descriptionGuide: z.string().optional(),
    designPresets: z.array(designPresetSchema).max(50).optional(),
  })
  .passthrough();
