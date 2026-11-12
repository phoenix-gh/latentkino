import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { mkdir, copyFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve, relative, extname, join, isAbsolute } from 'node:path';
import type { StudioDb } from './database';
import { assert, type MediaFile } from '../shared/domain';
export const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};
export class MediaStore {
  constructor(
    private db: StudioDb,
    public root: string,
  ) {}
  async importFile(source: string): Promise<MediaFile> {
    const extension = extname(source).toLowerCase();
    assert(MIME[extension], 'INVALID_MEDIA', '请选择支持的图片、视频或音频文件。');
    const s = await stat(source);
    assert(s.isFile() && s.size > 0, 'INVALID_MEDIA', '媒体文件为空或不可读取。');
    await mkdir(this.root, { recursive: true });
    const id = randomUUID(),
      path = join(this.root, id + extension),
      temp = path + '.part';
    try {
      await copyFile(source, temp);
      await rename(temp, path);
      return await this.register(path, id);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  /** 把程序生成的内容（如渲染好的封面）写成媒体文件：先写临时文件再改名，避免留下半个文件。 */
  async writeBuffer(data: Buffer, extension: '.png'): Promise<MediaFile> {
    assert(data.length > 0, 'INVALID_MEDIA', '媒体文件为空。');
    await mkdir(this.root, { recursive: true });
    const id = randomUUID();
    const path = join(this.root, id + extension);
    const temp = path + '.part';
    try {
      await writeFile(temp, data);
      await rename(temp, path);
      return await this.register(path, id);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  async register(path: string, id = randomUUID()): Promise<MediaFile> {
    const root = realpathSync(this.root),
      actual = realpathSync(path),
      rel = relative(root, actual);
    assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'INVALID_MEDIA_PATH');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(actual)) hash.update(chunk);
    const s = await stat(actual);
    assert(s.size > 0, 'INVALID_MEDIA', '媒体文件为空。');
    return this.db.put('file', id, {
      root,
      relativePath: rel,
      mime: MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
      sizeBytes: s.size,
      sha256: hash.digest('hex'),
    }).data;
  }
  resolve(id: string): string {
    assert(/^[a-f0-9-]{36}$/i.test(id), 'INVALID_MEDIA_PATH');
    const file = this.db.require<MediaFile>('file', id),
      root = realpathSync(file.root),
      path = realpathSync(resolve(root, file.relativePath)),
      rel = relative(root, path);
    assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'INVALID_MEDIA_PATH');
    return path;
  }
}
