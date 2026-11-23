import { z } from 'zod';
import { RETENTION_LEVELS } from '../../shared/reference-retention';

/** 逐镜头描述的镜头数上限；外部 agent 的能力说明使用同一个值。 */
export const H3_TOOL_MAX_SHOTS = 20;

export const toolMediaSchema = z.object({
  retention: z
    .object({ level: z.enum(RETENTION_LEVELS), note: z.string().trim().max(500).optional() })
    .optional(),
  fileId: z.string().uuid(),
  name: z.string().max(255),
  kind: z.enum(['image', 'video', 'audio']),
});
export const toolBoardTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('grid') }),
  z.object({ kind: z.literal('keyframe'), shotId: z.string().min(1).max(100) }),
  z.object({ kind: z.literal('last_frame') }),
]);
const versionSchema = z.object({
  id: z.string().min(1),
  fileId: z.string().uuid(),
  name: z.string().max(255),
  signature: z.string().max(1_000_000),
});
const boardDraftSchema = z.object({
  prompt: z.object({ zh: z.string().max(100_000), en: z.string().max(100_000) }),
  promptSignatures: z
    .object({ zh: z.string().max(1_000_000).optional(), en: z.string().max(1_000_000).optional() })
    .optional(),
  language: z.enum(['zh', 'en']).optional(),
  imports: z.array(versionSchema).max(100),
  adopted: versionSchema.optional(),
  role: z.enum(['first', 'last']).optional(),
});
export const h3ToolInputSchema = z.object({
  archiveId: z.string().uuid().optional(),
  mode: z.enum(['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference']),
  prompt: z.string().max(100_000),
  autoRewrite: z.boolean(),
  resolution: z.enum(['480p', '720p', '1080p', '2k', '4k']),
  aspectRatio: z.string(),
  seconds: z.number(),
  seed: z.number(),
  serviceId: z.string().uuid().optional(),
  firstFrame: toolMediaSchema.optional(),
  lastFrame: toolMediaSchema.optional(),
  references: z.array(toolMediaSchema).max(30),
  shots: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        start: z.number().nonnegative(),
        end: z.number().positive(),
        text: z.string().max(10_000),
        enabled: z.boolean().optional(),
      }),
    )
    .max(H3_TOOL_MAX_SHOTS)
    .optional(),
  storyboard: z
    .object({
      sessionId: z.string().uuid(),
      grid: boardDraftSchema,
      lastFrame: boardDraftSchema,
      keyframes: z
        .record(z.string(), boardDraftSchema)
        .refine((value) => Object.keys(value).length <= 20),
    })
    .optional(),
});
