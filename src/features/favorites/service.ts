import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { assert, type GenerationResult, type Job, type MediaFile } from '../../shared/domain';
import { removeRecordsAndOrphans, unlinkFiles } from '../projects/project-removal';
import type { ToolSnapshot } from '../h3-tool/types';
import type { Favorite, FavoriteKind, FavoriteReference } from './types';

function submittedReferences(tool?: ToolSnapshot): FavoriteReference[] {
  return (tool?.media ?? []).map((media, index) => {
    if (tool?.kind !== 'h3-video') return media;
    const mode = tool.input?.mode;
    if (mode === 'I2VA' || (mode === 'FL2VA' && index === 0)) return { ...media, role: 'first' };
    if (mode === 'L2VA' || mode === 'FL2VA') return { ...media, role: 'last' };
    return media;
  });
}

function favoriteSourceKey(resultId: string) {
  return createHash('sha256').update(resultId).digest('hex');
}

/** 收藏持有独立文件和提交时的提示词，删除生成历史后仍可查看。 */
export class FavoritesService {
  private pending = new Map<string, Promise<Favorite>>();
  constructor(
    private db: StudioDb,
    private media: MediaStore,
  ) {
    this.restoreLegacyFavorites();
  }

  private restoreLegacyFavorites() {
    this.db.transaction(() => {
      const legacy = this.db
        .list<Favorite>('favorite')
        .filter((item) => item.prompt === undefined || item.references === undefined);
      if (!legacy.length) return;
      // 旧收藏只保存了结果 ID 的摘要。在生成历史被清理前匹配一次并保存正文。
      const results = this.db.listProjection<Pick<GenerationResult, 'id' | 'jobId'>>('result', {
        id: 'id',
        jobId: 'jobId',
      });
      const jobsBySource = new Map(
        results.map((result) => [favoriteSourceKey(result.id), result.jobId]),
      );
      for (const favorite of legacy) {
        const jobId = jobsBySource.get(favorite.sourceKey);
        const snapshot = jobId ? this.db.get<Job>('job', jobId)?.data.snapshot : undefined;
        // 已有收藏与历史共用仍存在的原参考文件，通用孤立文件回收会检查收藏记录。
        const references =
          favorite.references ??
          submittedReferences(snapshot?.tool).filter((reference) =>
            this.db.get('file', reference.fileId),
          );
        this.db.put(
          'favorite',
          favorite.id,
          { ...favorite, prompt: favorite.prompt ?? snapshot?.prompt ?? '', references },
          favorite.revision,
        );
      }
    });
  }

  list(): Favorite[] {
    return this.db
      .list<Favorite>('favorite')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  find(input: { resultId: string }): Favorite | undefined {
    const resultId = z.string().uuid().parse(input.resultId);
    const sourceKey = favoriteSourceKey(resultId);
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
    const copies = new Map<string, MediaFile>();
    const copy = async (fileId: string) => {
      const existing = copies.get(fileId);
      if (existing) return existing.id;
      const file = await this.media.importFile(this.media.resolve(fileId), { category: '收藏' });
      copies.set(fileId, file);
      return file.id;
    };
    try {
      const fileId = await copy(source.id);
      const references: FavoriteReference[] = [];
      for (const reference of submittedReferences(job.snapshot.tool)) {
        references.push({ ...reference, fileId: await copy(reference.fileId) });
      }
      return this.db.put('favorite', randomUUID(), {
        name: `${{ image: '图片', video: '视频', audio: '音频' }[kind]} · ${new Date().toLocaleString('zh-CN')}`,
        kind,
        fileId,
        references,
        sourceKey: favoriteSourceKey(resultId),
        prompt: job.snapshot.prompt,
      }).data as Favorite;
    } catch (error) {
      const files = [...copies.values()];
      this.db.transaction(() => this.db.removeAll(files.map((file) => file.id)));
      await unlinkFiles(files.map((file) => join(file.root, file.relativePath)));
      throw error;
    }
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
