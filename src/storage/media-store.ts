import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { mkdir, copyFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve, relative, extname, join, isAbsolute, dirname } from 'node:path';
import type { StudioDb } from './database';
import { mediaDirectory, mediaOwner, type MediaOwner } from './media-layout';
import { assert, type MediaFile } from '../shared/domain';
export const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.apng': 'image/png',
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
/**
 * 媒体文件统一入口：调用方显式传入归属，目录规则由 media-layout 决定。
 * 不传归属的文件归入「公共素材/待归类」，不会根据当前页面或请求推断。
 */
export class MediaStore {
  constructor(
    private db: StudioDb,
    public root: string,
  ) {}
  /** 从任务、素材、视频等记录推导原始归属；推导不到时返回 undefined。 */
  owner(input: unknown): MediaOwner | undefined {
    return mediaOwner(this.db, input);
  }
  async importFile(source: string, owner?: MediaOwner): Promise<MediaFile> {
    const extension = extname(source).toLowerCase();
    assert(MIME[extension], 'INVALID_MEDIA', '请选择支持的图片、视频或音频文件。');
    const sourceInfo = await stat(source);
    assert(sourceInfo.isFile() && sourceInfo.size > 0, 'INVALID_MEDIA', '媒体文件为空或不可读取。');
    await mkdir(this.root, { recursive: true });
    const id = randomUUID();
    const path = join(this.root, id + extension);
    const temp = path + '.part';
    try {
      await copyFile(source, temp);
      await rename(temp, path);
      return await this.register(path, id, owner);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  /** 把程序生成的内容（如渲染好的封面）写成媒体文件：先写临时文件再改名，避免留下半个文件。 */
  async writeBuffer(data: Buffer, extension: string, owner?: MediaOwner): Promise<MediaFile> {
    assert(data.length > 0, 'INVALID_MEDIA', '媒体文件为空。');
    assert(
      extension === '.srt' || Object.hasOwn(MIME, extension),
      'INVALID_MEDIA',
      '不支持的文件格式。',
    );
    await mkdir(this.root, { recursive: true });
    const id = randomUUID();
    const path = join(this.root, id + extension);
    const temp = path + '.part';
    try {
      await writeFile(temp, data);
      await rename(temp, path);
      return await this.register(path, id, owner);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  async register(path: string, id = randomUUID(), owner?: MediaOwner): Promise<MediaFile> {
    assert(/^[a-f0-9-]{36}$/i.test(id), 'INVALID_MEDIA_PATH');
    const root = realpathSync(this.root);
    const actual = realpathSync(path);
    const rel = relative(root, actual);
    assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'INVALID_MEDIA_PATH');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(actual)) hash.update(chunk);
    const fileInfo = await stat(actual);
    assert(fileInfo.size > 0, 'INVALID_MEDIA', '媒体文件为空。');
    const mime = MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
    const resolvedOwner = owner ? { ...this.owner(owner), ...owner } : undefined;
    const destination = join(
      root,
      mediaDirectory(this.db, resolvedOwner, mime),
      id + extname(path),
    );
    await mkdir(dirname(destination), { recursive: true });
    const actualDirectory = realpathSync(dirname(destination));
    const directoryRelative = relative(root, actualDirectory);
    assert(
      directoryRelative && !directoryRelative.startsWith('..') && !isAbsolute(directoryRelative),
      'INVALID_MEDIA_PATH',
    );
    if (actual !== destination) await rename(actual, destination);
    return this.db.put('file', id, {
      root,
      relativePath: relative(root, destination),
      owner: resolvedOwner,
      mime,
      sizeBytes: fileInfo.size,
      sha256: hash.digest('hex'),
    }).data;
  }
  resolve(id: string): string {
    assert(/^[a-f0-9-]{36}$/i.test(id), 'INVALID_MEDIA_PATH');
    const file = this.db.require<MediaFile>('file', id);
    const root = realpathSync(file.root);
    const path = realpathSync(resolve(root, file.relativePath));
    const rel = relative(root, path);
    assert(rel && !rel.startsWith('..') && !isAbsolute(rel), 'INVALID_MEDIA_PATH');
    return path;
  }
}
