import { z } from 'zod';

export const MAX_CANVAS_LAYERS = 60;
export const MAX_CANVAS_SIDE = 2160;
export const MAX_LAYER_SIZE = MAX_CANVAS_SIDE * 4;
const side = z.number().int().min(32).max(MAX_CANVAS_SIDE);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const layer = {
  id: z.string().uuid(),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(MAX_LAYER_SIZE),
};

/** 图层按从下到上的顺序保存，坐标以子画布原始像素为单位，与成片画幅无关。 */
export const graphicCanvasSchema = z.object({
  name: z.string().trim().min(1).max(100),
  width: side,
  height: side,
  layers: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          ...layer,
          kind: z.literal('text'),
          text: z.string().max(2000),
          size: z.number().min(1).max(600),
          fill: color,
          font: z.string().min(1).max(100),
          bold: z.boolean(),
          align: z.enum(['left', 'center', 'right']),
        }),
        z.object({
          ...layer,
          kind: z.literal('image'),
          fileId: z.string().uuid(),
          name: z.string().max(200),
          aspect: z.number().finite().positive(),
        }),
        z.object({
          ...layer,
          kind: z.literal('line'),
          height: z.number().positive().max(MAX_LAYER_SIZE),
          fill: color,
        }),
      ]),
    )
    .min(1)
    .max(MAX_CANVAS_LAYERS)
    .refine((layers) => new Set(layers.map((item) => item.id)).size === layers.length),
});

export type GraphicCanvas = z.infer<typeof graphicCanvasSchema>;
export type CanvasLayer = GraphicCanvas['layers'][number];
