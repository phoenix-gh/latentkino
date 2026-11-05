import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../../src/storage/database';
import type { ProjectService } from '../../../src/features/projects/service';
import type { AssetService } from '../../../src/features/assets/service';
import { StoryboardService } from '../../../src/features/storyboard/service';
import type { Segment } from '../../../src/shared/domain';

export type SeedShot = {
  title: string;
  description: string;
  seconds: number;
  shots: { start: number; end: number; text: string }[];
  ambience?: string;
};

/**
 * 写入一份分镜规划并同步出分镜段和视频段落，与应用里“规划分镜”后的数据一致。
 * 返回按顺序排列的视频段落，测试可以在其上写入采用结果等状态。
 */
export function seedStoryboard(
  db: StudioDb,
  projects: ProjectService,
  assets: AssetService,
  videoId: string,
  shots: SeedShot[],
): Segment[] {
  db.put(
    'stage',
    randomUUID(),
    {
      videoId,
      stage: 'storyboard',
      content: shots.map((shot) => ({ ambience: '', ...shot })),
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    videoId,
  );
  new StoryboardService(db, projects, assets, {} as any, {} as any, {} as any).get({ videoId });
  return projects.workspace(videoId).segments;
}
