/**
 * MCP 历史记录的预览图：图片结果缩小后返回，视频结果使用后台生成的首帧缩略图。
 * 原图可能是 4K PNG，直接返回会让 agent 的上下文过大，所以统一缩到长边 512 像素的 JPEG。
 */
import { nativeImage } from 'electron';
import type { Result } from '../shared/domain';

const PREVIEW_LONG_EDGE = 512;
const PREVIEW_JPEG_QUALITY = 80;

type ResolvedFile = { path: string; file: { mime: string } };

export function createPreviewLoader(
  request: (method: string, input?: unknown) => Promise<Result<any>>,
) {
  async function resolveFile(fileId: string): Promise<ResolvedFile | undefined> {
    const resolved = await request('_files.resolve', { id: fileId });
    return resolved.ok ? (resolved.value as ResolvedFile) : undefined;
  }

  return async function loadPreview(fileId: string) {
    let resolved = await resolveFile(fileId);
    if (!resolved) return undefined;
    if (resolved.file.mime.startsWith('video/')) {
      const thumbnail = await request('media.thumbnail', { fileId });
      if (!thumbnail.ok) return undefined;
      resolved = await resolveFile(thumbnail.value.fileId);
      if (!resolved) return undefined;
    }
    if (!resolved.file.mime.startsWith('image/')) return undefined;
    // nativeImage 不支持的格式（如 WebP）会得到空图，此时不附预览。
    const image = nativeImage.createFromPath(resolved.path);
    if (image.isEmpty()) return undefined;
    const size = image.getSize();
    const scale = Math.min(1, PREVIEW_LONG_EDGE / Math.max(size.width, size.height));
    const resized =
      scale < 1
        ? image.resize({
            width: Math.round(size.width * scale),
            height: Math.round(size.height * scale),
            quality: 'good',
          })
        : image;
    return {
      data: resized.toJPEG(PREVIEW_JPEG_QUALITY).toString('base64'),
      mimeType: 'image/jpeg',
    };
  };
}
