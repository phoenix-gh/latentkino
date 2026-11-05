import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';

test('故事脚本只带共享素材，素材提取仍能看到本集素材', async () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({
      projectId: f.project.id,
      title: 'Episode',
      brief: '捡松果',
    });
    f.assets.create({
      projectId: f.project.id,
      type: 'character',
      name: '栗栗',
      description: '小刺猬',
      prompt: '',
    });
    f.assets.create({
      projectId: f.project.id,
      videoId: video.id,
      type: 'scene',
      name: '旧剧本的森林',
      description: '上一版剧本提取的场景',
      prompt: '',
    });
    const author = new AuthoringService(f.db, f.projects, {} as any, {} as any);
    const names = (operation: string) =>
      JSON.parse(
        (
          author.templateContext({ videoId: video.id, operation } as any).currentValues as Record<
            string,
            string
          >
        ).assets,
      ).map((asset: { name: string }) => asset.name);
    expect(names('script')).toEqual(['栗栗']);
    expect(names('assets').sort()).toEqual(['旧剧本的森林', '栗栗'].sort());
  }));
