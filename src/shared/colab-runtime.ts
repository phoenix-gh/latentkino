import { z } from 'zod';

export const colabSpecSchema = z.object({
  variant: z.enum(['VARIANT_CPU', 'VARIANT_GPU', 'VARIANT_TPU']),
  accelerator: z.string(),
  shape: z.string(),
});

export type ColabSpec = z.infer<typeof colabSpecSchema>;

const shapeLabels: Record<string, string> = {
  SHAPE_HIGHMEM: '高内存',
  // API 只提供规格代号，同一档位在不同 GPU 上可以有不同的实际内存。
  SHAPE_STANDARD: '默认规格',
};

export function colabSpecLabel(spec: ColabSpec) {
  const accelerator = spec.variant === 'VARIANT_CPU' ? 'CPU' : spec.accelerator;
  return accelerator + ' · ' + (shapeLabels[spec.shape] ?? spec.shape);
}
