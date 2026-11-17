import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { assert, type GenerationResult, type Job, type MediaFile } from '../../shared/domain';
import { removeRecordsAndOrphans, unlinkFiles } from '../projects/project-removal';
import type { Favorite, FavoriteKind } from './types';

/** 收藏持有独立文件；来源只保存摘要，删除生成历史不受收藏引用影响。 */
export class FavoritesService {
  private pending = new Map<string, Promise<Favorite>>();
  constructor(
    private db: StudioDb,
    private media: MediaStore,
  ) {}

  list(): Favorite[] {
    return this.db
      .list<Favorite>('favorite')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  find(input: { resultId: string }): Favorite | undefined {
    const resultId = z.string().uuid().parse(input.resultId);
    const sourceKey = createHash('sha256').update(resultId).digest('hex');
    return this.list().find((item) => item.sourceKey === sourceKey);
  }

  async add(input: { resultId: string }): Promise<Favorite> {
    const resultId = z.string().uuid().parse(input.resultId);
    const existing = this.find({ resultId });
    if (existing) return existing;
    const pending = this.pending.get(resultId);
    if (pending) return pending;
    const operation = this.copyResult(resultId);
    this.pending.set(resultId, operation);
    try {
      return await operation;
    } finally {
      this.pending.delete(resultId);
    }
  }

  private async copyResult(resultId: string): Promise<Favorite> {
    const result = this.db.require<GenerationResult>('result', resultId);
    const job = this.db.require<Job>('job', result.jobId);
    assert(
      job.status === 'succeeded' && job.snapshot.tool,
      'INVALID_RESULT',
      '只能收藏已成功生成的工具结果。',
    );
    const source = this.db.require<MediaFile>('file', result.fileId);
    const kind = source.mime.split('/')[0] as FavoriteKind;
    assert(
      ['image', 'video', 'audio'].includes(kind),
      'INVALID_MEDIA',
      '仅支持收藏图片、视频和音频。',
    );
    const file = await this.media.importFile(this.media.resolve(source.id), { category: '收藏' });
    return this.db.put('favorite', randomUUID(), {
      name: `${{ image: '图片', video: '视频', audio: '音频' }[kind]} · ${new Date().toLocaleString('zh-CN')}`,
      kind,
      fileId: file.id,
      sourceKey: createHash('sha256').update(resultId).digest('hex'),
    }).data as Favorite;
  }

  async remove(input: { favoriteId: string }) {
    const favoriteId = z.string().uuid().parse(input.favoriteId);
    const paths = this.db.transaction(() => {
      const favorite = this.db.require<Favorite>('favorite', favoriteId);
      return removeRecordsAndOrphans(
        this.db,
        [{ kind: 'favorite', id: favorite.id, data: JSON.stringify(favorite) }],
        '收藏正在使用中。',
      );
    });
    return unlinkFiles(paths);
  }
}
