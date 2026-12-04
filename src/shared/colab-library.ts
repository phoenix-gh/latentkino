import { z } from 'zod';
export const pluginPresets = [
  'ltdrdata/ComfyUI-Manager',
  'Kosinkadink/ComfyUI-VideoHelperSuite',
  'rgthree/rgthree-comfy',
  'kijai/ComfyUI-KJNodes',
  'city96/ComfyUI-GGUF',
];
export const defaultPluginRepos = pluginPresets.map((path) => 'https://github.com/' + path);
export type SourceTab = 'plugins' | 'models';
export const modelCategories = [
  'checkpoints',
  'diffusion_models',
  'text_encoders',
  'vae',
  'loras',
  'embeddings',
  'upscale_models',
  'latent_upscale_models',
  'controlnet',
  'clip_vision',
  'unet',
  'clip',
] as const;
export const pluginRepoSchema = z
  .string()
  .trim()
  .regex(/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9_.-]*\/?$/i)
  .transform((url) =>
    url
      .replace(/^https:\/\/github\.com\//i, 'https://github.com/')
      .replace(/\/$/, '')
      .replace(/\.git$/i, ''),
  );
export const modelName = z
  .string()
  .trim()
  .max(512)
  .transform((name) => name.replaceAll('\\', '/'))
  .refine((name) =>
    name
      .split('/')
      .every((part) => /^[^.:\x00-\x1f][^:\x00-\x1f]*$/.test(part) && part.length <= 240),
  )
  .refine((name) => /\.(safetensors|gguf|ckpt|pth|pt|bin|onnx)$/i.test(name));
export const modelSchema = z.object({
  name: modelName,
  category: z.enum(modelCategories),
  url: z
    .string()
    .url()
    .refine((value) => {
      const url = URL.parse(value);
      return !!url && url.protocol === 'https:' && !url.username && !url.password;
    }),
  cache: z.boolean(),
});
const sourceChanges = [
  z.object({
    kind: z.literal('savePluginSource'),
    repo: pluginRepoSchema,
    previousRepo: pluginRepoSchema.optional(),
  }),
  z.object({ kind: z.literal('removePluginSource'), repo: pluginRepoSchema }),
  z.object({
    kind: z.literal('registerModel'),
    model: modelSchema.omit({ cache: true }),
    createOnly: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('removeModelSource'),
    name: modelName,
    category: z.enum(modelCategories),
  }),
] as const;
export type SourceChange = z.input<(typeof sourceChanges)[number]>;
export const libraryChange = z.discriminatedUnion('kind', [
  ...sourceChanges,
  z.object({ kind: z.literal('plugin'), repo: pluginRepoSchema, installed: z.boolean() }),
  z.object({ kind: z.literal('model'), model: modelSchema }),
  z.object({
    kind: z.literal('selectModel'),
    name: modelName,
    category: z.enum(modelCategories),
    cache: z.boolean(),
  }),
  z.object({ kind: z.literal('removeModel'), name: modelName, category: z.enum(modelCategories) }),
  z.object({
    kind: z.literal('downloadModel'),
    name: modelName,
    category: z.enum(modelCategories),
  }),
  z.object({ kind: z.literal('cancelModelDownload'), id: z.string().uuid() }),
]);
export type LibraryChange = z.input<typeof libraryChange>;
export type ColabModel = z.infer<typeof modelSchema>;
export type CatalogModel = Omit<ColabModel, 'cache'>;
export function dependencyKey(item: { name: string; category?: ColabModel['category'] }) {
  return (item.category ?? '') + '/' + item.name;
}
function h3Model(
  category: ColabModel['category'],
  name: string,
  size: string,
  repository = 'Comfy-Org/MiniMax-H3',
) {
  return {
    model: {
      category,
      name,
      url: `https://huggingface.co/${repository}/resolve/main/${category}/${name}`,
      cache: false,
    },
    size,
  };
}
export const modelPresets = [
  h3Model('vae', 'minimax_h3_video_vae_int8_convrot.safetensors', '2.62 GB'),
  h3Model('vae', 'minimax_h3_audio_vae_fp32.safetensors', '577.2 MB'),
  h3Model('text_encoders', 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', '14.61 GB'),
  h3Model('diffusion_models', 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', '19.53 GB'),
  h3Model('loras', 'pika_h3_flex_fl2va_v1_bf16.safetensors', '1.96 GB'),
  h3Model('diffusion_models', 'minimax_h3_ref2va_pruned_int8_convrot.safetensors', '19.53 GB'),
  h3Model('loras', 'pika_h3_flex_ref2va_v1_bf16.safetensors', '1.96 GB'),
  h3Model('loras', 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors', '1.96 GB'),
  h3Model('loras', 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', '1.96 GB'),
  h3Model('loras', 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors', '1.96 GB'),
  h3Model(
    'diffusion_models',
    'fasth3_omniref_8step_pruned_int8_convrot.safetensors',
    '22.21 GB',
    'FastVideo/FastH3-Omni-Comfy',
  ),
  h3Model(
    'diffusion_models',
    'fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors',
    '22.13 GB',
    'FastVideo/FastVideo-FastH3-Comfy',
  ),
];
export function modelCatalog(registered: CatalogModel[]) {
  const entries = new Map<string, { model: ColabModel; size?: string }>(
    modelPresets.map((entry) => [dependencyKey(entry.model), entry]),
  );
  for (const source of registered) {
    const key = dependencyKey(source);
    if (entries.get(key)?.model.url !== source.url)
      entries.set(key, { model: { ...source, cache: false } });
  }
  return [...entries.values()];
}
export type CloudPluginEntry = { repo: string; installed: boolean };
export type ColabLibrary = {
  plugins: CloudPluginEntry[];
  models: ColabModel[];
};

export const xiangongLibraryChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('plugin'), repo: pluginRepoSchema, installed: z.boolean() }),
  z.object({
    kind: z.literal('downloadModel'),
    name: modelName,
    category: z.enum(modelCategories),
  }),
  z.object({ kind: z.literal('cancelModelDownload'), id: z.string().uuid() }),
  z.object({ kind: z.literal('syncPlugins') }),
]);
export type XiangongLibraryChange = z.input<typeof xiangongLibraryChange>;

type JobState = {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
};
export type PluginJob = JobState &
  Extract<LibraryChange, { kind: 'plugin' }> & {
    lines: string[];
  };
export type ModelDownloadJob = JobState &
  Extract<LibraryChange, { kind: 'downloadModel' }> & {
    error?: string;
  };
