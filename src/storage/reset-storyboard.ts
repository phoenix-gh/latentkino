/**
 * 分镜段改为结构化镜头（ADR-0006）时的一次性清理：旧分镜数据不迁移，用户从剧本重新规划。
 *
 * 只处理分镜制作模式的视频：删除分镜段、规划记录、视频分段及其生成任务与结果，
 * 以及由分段派生的剪辑与接缝；剧本、素材（含截取帧和分镜图片）和媒体文件保留。
 * 持续镜头模式的视频不受影响。
 */
import { STAGES, type Video } from '../shared/domain';

/** 清理需要的记录读写能力；不直接引用 StudioDb，避免与 database.ts 互相推断类型。 */
type RecordStore = {
  get<T>(kind: string, id: string): { revision: number; data: T } | undefined;
  put(
    kind: string,
    id: string,
    input: unknown,
    expectedRevision?: number,
    parentId?: string,
  ): unknown;
  remove(kind: string, id: string): boolean;
  list<T>(kind: string, parentId?: string): T[];
  transaction<T>(fn: () => T): T;
};

/** 分镜及之后的阶段回到未开始，剧本和素材阶段的状态不变。 */
const RESET_STAGES = STAGES.slice(STAGES.indexOf('storyboard'));

/** 由视频直接拥有、随分镜一起清理的记录；顺序保证先删子记录再删父记录。 */
const VIDEO_OWNED_KINDS = ['edit_output', 'edit_source', 'edit', 'seam', 'shot', 'board_shot'];

export function resetStoryboardData(db: RecordStore): void {
  db.transaction(() => {
    const videos = db
      .list<Video>('video')
      .filter((video) => (video.productionMode ?? 'storyboard') === 'storyboard');
    for (const video of videos) {
      const segments = db.list<{ id: string }>('segment', video.id);
      for (const segment of segments) {
        for (const job of db.list<{ id: string }>('job', segment.id)) {
          for (const kind of ['result', 'image_job_receipt'])
            for (const child of db.list<{ id: string }>(kind, job.id)) db.remove(kind, child.id);
          db.remove('job', job.id);
        }
        db.remove('segment', segment.id);
      }
      for (const kind of VIDEO_OWNED_KINDS)
        for (const record of db.list<{ id: string }>(kind, video.id)) db.remove(kind, record.id);
      db.remove('board_migration', `board-migration:${video.id}`);
      for (const stage of db.list<{ id: string; stage: string }>('stage', video.id))
        if ((RESET_STAGES as readonly string[]).includes(stage.stage)) db.remove('stage', stage.id);
      const stageStates = { ...video.stageStates };
      for (const stage of RESET_STAGES) delete stageStates[stage];
      const stored = db.get<Video>('video', video.id)!;
      db.put('video', video.id, { ...stored.data, stageStates }, stored.revision);
    }
  });
}
