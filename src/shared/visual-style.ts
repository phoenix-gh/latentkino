import { assert, type Entity } from './domain';

export interface StylePreset extends Entity {
  name: string;
  prompt: string;
  deletedAt?: string;
}
export type VideoVisualStyle =
  | { mode: 'inherit' | 'none' }
  | {
      mode: 'custom';
      name: string;
      prompt: string;
      presetId?: string;
      presetRevision?: number;
    };

export function validateStyleContent(value: { name: unknown; prompt: unknown }): {
  name: string;
  prompt: string;
} {
  assert(
    typeof value.name === 'string' &&
      value.name.trim().length > 0 &&
      value.name.trim().length <= 100,
    'INVALID_STYLE_NAME',
    '风格名称需为 1–100 个字符。',
  );
  assert(
    typeof value.prompt === 'string' &&
      value.prompt.trim().length > 0 &&
      value.prompt.trim().length <= 12000,
    'INVALID_STYLE_PROMPT',
    '请填写风格描述，最多 12000 个字符。',
  );
  return { name: value.name.trim(), prompt: value.prompt.trim() };
}

export function validateVideoVisualStyle(value: unknown): VideoVisualStyle {
  assert(
    value && typeof value === 'object' && !Array.isArray(value),
    'INVALID_VISUAL_STYLE',
    '请选择有效的视觉风格。',
  );
  const style = value as Record<string, unknown>;
  if (style.mode === 'inherit' || style.mode === 'none') return { mode: style.mode };
  assert(style.mode === 'custom', 'INVALID_VISUAL_STYLE', '请选择有效的视觉风格。');
  const content = validateStyleContent({ name: style.name, prompt: style.prompt });
  assert(
    style.presetId === undefined ||
      (typeof style.presetId === 'string' &&
        style.presetId.length > 0 &&
        style.presetId.length <= 100),
    'INVALID_VISUAL_STYLE',
  );
  assert(
    style.presetRevision === undefined ||
      (Number.isSafeInteger(style.presetRevision) && Number(style.presetRevision) > 0),
    'INVALID_VISUAL_STYLE',
  );
  return {
    mode: 'custom',
    ...content,
    ...(style.presetId
      ? {
          presetId: style.presetId as string,
          presetRevision: style.presetRevision as number | undefined,
        }
      : {}),
  };
}

export function resolveVisualStyle(
  video: { visualStyle?: VideoVisualStyle },
  project: { style: string },
): string {
  const style = video.visualStyle;
  return style?.mode === 'none' ? '' : style?.mode === 'custom' ? style.prompt : project.style;
}
