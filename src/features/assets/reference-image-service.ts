import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { assert, type MediaFile, type ReferenceImage } from '../../shared/domain';
import { probeMedia } from '../media/process';

/** 参考图只属于当前项目，不自动创建素材卡片。 */
export class ReferenceImageService {
  constructor(
    private db: StudioDb,
    private media: MediaStore,
  ) {}

  async upload(input: { projectId: string; paths?: string[] }): Promise<ReferenceImage[]> {
    this.db.require('project', input.projectId);
    assert(input.paths?.length, 'INVALID_PATH');
    const images: ReferenceImage[] = [];
    const existingNames = new Set(
      this.db.list<ReferenceImage>('reference_image', input.projectId).map((image) => image.name),
    );
    for (const path of input.paths) {
      assert(
        ['.png', '.jpg', '.jpeg', '.webp'].includes(extname(path).toLowerCase()),
        'INVALID_MEDIA',
        '请选择 PNG、JPEG 或 WebP 图片。',
      );
      await probeMedia(path);
      const file = await this.media.importFile(path);
      const originalName = basename(path).replace(/[\[\]\n]/g, '') || '参考图';
      let name = originalName;
      let suffix = 2;
      while (existingNames.has(name)) {
        name = `${originalName} (${suffix})`;
        suffix += 1;
      }
      existingNames.add(name);
      const image = this.db.put(
        'reference_image',
        randomUUID(),
        { projectId: input.projectId, fileId: file.id, name },
        0,
        input.projectId,
      ).data;
      images.push(image);
    }
    return images;
  }

  resolve(projectId: string, ids: string[]) {
    return ids.map((id) => {
      const image = this.db.require<ReferenceImage>('reference_image', id);
      assert(image.projectId === projectId, 'PROJECT_MISMATCH', '参考图不属于当前项目。');
      const file = this.db.require<MediaFile>('file', image.fileId);
      assert(['image/png', 'image/jpeg', 'image/webp'].includes(file.mime), 'INVALID_MEDIA');
      return { image, file };
    });
  }
}
