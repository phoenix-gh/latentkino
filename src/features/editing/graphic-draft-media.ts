import { randomUUID } from 'node:crypto';
import { assert } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { removeOrphanedFiles, unlinkFiles } from '../projects/project-removal';
import { graphicMediaIds } from './graphics';
import type { EditDocument } from './types';

type GraphicDraft = { sessionId: string; fileIds: string[] };
type StagedGraphic = { id: string; fileId: string; sourceIds: string[]; sessionId?: string };
export type GraphicDraftUpdate = {
  videoId: string;
  sessionId: string;
  action: 'open' | 'sync' | 'close' | 'discard';
  fileIds?: string[];
};

/** 剪辑工作台只有一个主窗口。持久记录让后台热更新保留内存草稿的文件；
 * 重新打开工作台才接管上一会话。异步导入与应用的结果先单独暂存，避免同步撤销栈时提前回收。
 */
export class GraphicDraftMedia {
  private pendingUnlinks = new Set<ReturnType<typeof unlinkFiles>>();
  constructor(private db: StudioDb) {}

  private async unlinkDraftFiles(paths: string[]) {
    const task = unlinkFiles(paths);
    this.pendingUnlinks.add(task);
    try {
      return await task;
    } finally {
      this.pendingUnlinks.delete(task);
    }
  }

  stage(videoId: string, sessionId: string | undefined, fileId: string, sourceIds: string[] = []) {
    if (sessionId && this.draft(videoId)?.sessionId !== sessionId) {
      // 文件选择或写盘期间用户可能已离开剪辑。只释放刚产生的孤立文件。
      void this.unlinkDraftFiles(this.db.transaction(() => removeOrphanedFiles(this.db, [fileId])));
      assert(false, 'CANCELLED', '剪辑工作台已关闭。');
    }
    this.db.put(
      'edit_canvas_render',
      randomUUID(),
      { videoId, sessionId, fileId, sourceIds },
      0,
      videoId,
    );
  }

  private draft(videoId: string) {
    return this.db.get<GraphicDraft>('edit_graphic_draft', `graphic-draft:${videoId}`)?.data;
  }

  private removeStaged(staged: StagedGraphic[], candidates: Set<string>) {
    for (const item of staged) {
      candidates.add(item.fileId);
      for (const id of item.sourceIds) candidates.add(id);
      this.db.remove('edit_canvas_render', item.id);
    }
  }

  /** 主窗口完成离开确认后才会销毁。后台单独热更新时，界面仍持有这些撤销记录。 */
  async releaseWorkspace() {
    const paths = this.db.transaction(() => {
      const candidates = new Set<string>();
      for (const draft of this.db.list<GraphicDraft & { id: string }>('edit_graphic_draft')) {
        for (const id of draft.fileIds) candidates.add(id);
        this.db.remove('edit_graphic_draft', draft.id);
      }
      this.removeStaged(this.db.list<StagedGraphic>('edit_canvas_render'), candidates);
      return removeOrphanedFiles(this.db, candidates);
    });
    // 窗口导航或 close/sync 可能已经提交了删除事务，但此前启动的磁盘删除仍在进行。
    const previous = [...this.pendingUnlinks];
    const result = await this.unlinkDraftFiles(paths);
    await Promise.all(previous);
    return result;
  }

  async update({ videoId, sessionId, action, fileIds = [] }: GraphicDraftUpdate) {
    const paths = this.db.transaction(() => {
      const current = this.draft(videoId);
      if (action === 'open' && current?.sessionId === sessionId) return [];
      if (action !== 'open' && current?.sessionId !== sessionId) return [];
      const draftId = `graphic-draft:${videoId}`;
      const staged = this.db.list<StagedGraphic>('edit_canvas_render', videoId);
      const requested = new Set(fileIds);
      const previous = current?.fileIds ?? [];
      const released = new Set(action === 'discard' ? [] : previous);
      const owned = staged.filter((item) => item.sessionId === sessionId);
      if (action === 'open') {
        this.db.put('edit_graphic_draft', draftId, { sessionId, fileIds: [] }, undefined, videoId);
        this.removeStaged(staged, released);
      } else if (action === 'close') {
        this.db.remove('edit_graphic_draft', draftId);
        this.removeStaged(owned, released);
      } else if (action === 'discard') {
        this.removeStaged(
          owned.filter((item) => requested.has(item.fileId)),
          released,
        );
      } else {
        // 仅已保存或后台确实交付过的文件才可进入会话；传入的任意 ID 不能成为回收候选。
        const available = new Set(previous);
        for (const item of owned) {
          available.add(item.fileId);
          for (const id of item.sourceIds) available.add(id);
        }
        for (const doc of this.db.list<EditDocument>('edit', videoId)) {
          for (const id of graphicMediaIds([
            ...(doc.graphics ?? []),
            ...(doc.graphicLibrary ?? []),
          ]))
            available.add(id);
        }
        const next = [...requested].filter((id) => available.has(id));
        this.db.put(
          'edit_graphic_draft',
          draftId,
          { sessionId, fileIds: next },
          undefined,
          videoId,
        );
        this.removeStaged(
          owned.filter((item) => requested.has(item.fileId)),
          released,
        );
        for (const id of next) released.delete(id);
      }
      return removeOrphanedFiles(this.db, released);
    });
    return this.unlinkDraftFiles(paths);
  }
}
