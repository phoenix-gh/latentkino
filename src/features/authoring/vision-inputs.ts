import { readFile, stat } from 'node:fs/promises';
import { assert, StudioError } from '../../shared/domain';
import type { MediaStore } from '../../storage/media-store';
import type { StudioDb } from '../../storage/database';
import type { MediaFile } from '../../shared/domain';
import type { LlmMessage, LlmContentPart } from './llm-client';
export async function attachVisionInputs(
  messages: LlmMessage[],
  fileIds: string[],
  db: StudioDb,
  media: MediaStore,
): Promise<LlmMessage[]> {
  if (!fileIds.length) return messages;
  const files = fileIds.map((id) => {
    try {
      const file = db.require<MediaFile>('file', id);
      assert(
        ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.mime),
        'INVALID_IMAGE',
        '请使用 PNG、JPEG、WebP 或 GIF 图片。',
      );
      return { file, path: media.resolve(id) };
    } catch (error) {
      if (error instanceof StudioError && error.code === 'INVALID_IMAGE') throw error;
      throw new StudioError('MISSING_INPUT', '引用图片文件已不可用，请重新选择素材。');
    }
  });
  const sizes = await Promise.all(
    files.map(async (item) => {
      try {
        return (await stat(item.path)).size;
      } catch {
        throw new StudioError('MISSING_INPUT', '引用图片文件已不可用，请重新选择素材。');
      }
    }),
  );
  assert(
    sizes.every((size) => size > 0 && size <= 20 * 1024 * 1024) &&
      sizes.reduce((a, b) => a + b, 0) <= 50 * 1024 * 1024,
    'IMAGE_TOO_LARGE',
    'LLM 图片输入单张须不超过 20 MB、合计不超过 50 MB，请缩小图片后重试。',
  );
  const parts: LlmContentPart[] = await Promise.all(
    files.map(async ({ file, path }) => {
      try {
        const bytes = await readFile(path);
        assert(bytes.length > 0 && bytes.length <= 20 * 1024 * 1024, 'IMAGE_TOO_LARGE');
        return {
          type: 'image_url' as const,
          image_url: { url: `data:${file.mime};base64,${bytes.toString('base64')}` },
        };
      } catch (error) {
        if (error instanceof StudioError) throw error;
        throw new StudioError('MISSING_INPUT', '引用图片文件已不可用，请重新选择素材。');
      }
    }),
  );
  let index = -1;
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user') {
      index = i;
      break;
    }
  assert(index >= 0, 'INVALID_TEMPLATE');
  return messages.map((message, i) =>
    i === index
      ? {
          ...message,
          content: [
            ...(typeof message.content === 'string'
              ? [{ type: 'text' as const, text: message.content }]
              : message.content),
            ...parts,
          ],
        }
      : message,
  );
}
