import { randomUUID } from 'node:crypto';
import { join, extname } from 'node:path';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { assert, type GenerationResult, type MediaFile } from '../../shared/domain';
import { probeMedia, resolveToolPath, runMediaTool } from './process';
export class MediaService {
  private thumbnails = new Map<string, Promise<{ fileId: string }>>();
  private thumbnailQueue: Promise<unknown> = Promise.resolve();
  constructor(
    private db: StudioDb,
    private media: MediaStore,
  ) {}
  thumbnail(input: { fileId: string }): Promise<{ fileId: string }> {
    const pending = this.thumbnails.get(input.fileId);
    if (pending) return pending;
    const task = this.thumbnailQueue
      .then(() => this.createThumbnail(input.fileId))
      .finally(() => this.thumbnails.delete(input.fileId));
    this.thumbnailQueue = task.catch(() => {});
    this.thumbnails.set(input.fileId, task);
    return task;
  }
  private async createThumbnail(id: string): Promise<{ fileId: string }> {
    const path = this.media.resolve(id),
      file = this.db.require<MediaFile>('file', id);
    if (file.mime.startsWith('image/')) return { fileId: id };
    const key = `thumbnail-${id}`,
      cached = this.db.get<{ fileId: string }>('thumbnail', key);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return { fileId: cached.data.fileId };
      } catch {}
    }
    const output = join(this.media.root, randomUUID() + '.jpg');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-i',
      path,
      '-frames:v',
      '1',
      '-vf',
      "scale=w='min(320,iw)':h=-2",
      '-q:v',
      '3',
      output,
    ]);
    const thumbnail = await this.media.register(output);
    this.db.put('thumbnail', key, { fileId: thumbnail.id });
    return { fileId: thumbnail.id };
  }
  async preview(input: { resultId?: string; fileId?: string; forceProxy?: boolean }) {
    const id =
      input.fileId ??
      (input.resultId
        ? this.db.require<GenerationResult>('result', input.resultId).fileId
        : undefined);
    assert(id, 'NOT_FOUND');
    const path = this.media.resolve(id),
      file = this.db.require<MediaFile>('file', id);
    if (file.mime.startsWith('image/'))
      return { fileId: id, url: `studio-media://media/${id}`, image: true };
    const info = await probeMedia(path);
    if (
      !input.forceProxy &&
      ['h264', 'vp8', 'vp9', 'av1'].includes(info.videoCodec) &&
      ['.mp4', '.webm'].includes(extname(path))
    )
      return { fileId: id, url: `studio-media://media/${id}`, image: false };
    const cached = this.db.get<{ fileId: string }>('preview', `preview-${id}`);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return {
          fileId: cached.data.fileId,
          url: `studio-media://media/${cached.data.fileId}`,
          image: false,
        };
      } catch {}
    }
    const proxy = join(this.media.root, randomUUID() + '.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-i',
      path,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      proxy,
    ]);
    const out = await this.media.register(proxy);
    this.db.put('preview', `preview-${id}`, { fileId: out.id });
    return { fileId: out.id, url: `studio-media://media/${out.id}`, image: false };
  }
}
