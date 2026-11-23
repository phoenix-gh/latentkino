import type { ToolMediaKind } from './types';

export const MEDIA_EXTENSIONS: Record<ToolMediaKind, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'webp'],
  video: ['mp4', 'webm', 'mov', 'mkv'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
};

export function toolMediaKind(name: string): ToolMediaKind {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  for (const kind of ['image', 'video', 'audio'] as const) {
    if (MEDIA_EXTENSIONS[kind].includes(extension)) return kind;
  }
  throw new Error(`不支持的素材格式：${name}`);
}
