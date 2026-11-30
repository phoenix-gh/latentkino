import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AgentProjectService } from '../../src/features/agent/project-service';
import { isAllowedMethod } from '../../src/shared/api';

function withTempProjectService(
  run: (ctx: {
    db: ReturnType<typeof openDatabase>;
    projects: ProjectService;
    agent: AgentProjectService;
    events: unknown[];
  }) => Promise<void> | void,
) {
  const dir = mkdtempSync(join(tmpdir(), 'mk-agent-project-'));
  const db = openDatabase(join(dir, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const events: unknown[] = [];
  const agent = new AgentProjectService(db, projects, (event) => events.push(event));
  return Promise.resolve(run({ db, projects, agent, events })).finally(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

describe('AgentProjectService', () => {
  it('registers all project and video management agent methods in API_METHODS', () => {
    for (const method of [
      'getProject',
      'createProject',
      'updateProject',
      'deleteProject',
      'createVideo',
      'updateVideo',
      'deleteVideo',
    ]) {
      expect(isAllowedMethod(`agent.${method}`)).toBe(true);
    }
  });

  it('supports full project and video lifecycle management with revision guards', async () => {
    await withTempProjectService(async ({ agent, events }) => {
      const createdProject = agent.createProject({
        name: '雨夜悬疑系列',
        description: '三集短剧',
        style: '雨夜胶片写实',
        productionMode: 'storyboard',
        aspectRatio: '9:16',
        resolution: '720p',
      });
      expect(createdProject.name).toBe('雨夜悬疑系列');
      expect(createdProject.description).toBe('三集短剧');
      expect(createdProject.defaultSpec.aspectRatio).toBe('9:16');
      expect(createdProject.defaultSpec.resolution).toBe('720p');
      expect(createdProject.videoCount).toBe(0);

      const loadedProject = agent.getProject({ projectId: createdProject.id });
      expect(loadedProject).toMatchObject({
        id: createdProject.id,
        revision: createdProject.revision,
        name: '雨夜悬疑系列',
      });

      const updatedProject = agent.updateProject({
        projectId: createdProject.id,
        expectedRevision: createdProject.revision,
        name: '雨夜悬疑系列 S1',
        style: '暗调胶片写实',
        ratioLocked: true,
      });
      expect(updatedProject.name).toBe('雨夜悬疑系列 S1');
      expect(updatedProject.ratioLocked).toBe(true);
      expect(updatedProject.revision).toBeGreaterThan(createdProject.revision);

      // 使用旧 revision 修改项目应当报冲突
      expect(() =>
        agent.updateProject({
          projectId: createdProject.id,
          expectedRevision: createdProject.revision,
          name: '过期修改',
        }),
      ).toThrow(/项目已更新/);

      const createdVideo = agent.createVideo({
        projectId: createdProject.id,
        title: '第一集：末班车',
        brief: '司机在末班车上收到一张明天的车票。',
      });
      expect(createdVideo.title).toBe('第一集：末班车');
      expect(createdVideo.spec.aspectRatio).toBe('9:16');
      expect(agent.getProject({ projectId: createdProject.id }).videoCount).toBe(1);

      const updatedVideo = agent.updateVideo({
        videoId: createdVideo.id,
        expectedRevision: createdVideo.revision,
        title: '第一集：末班车（修订）',
        resolution: '480p',
        visualStyle: { mode: 'custom', name: '黑白悬疑', prompt: '高对比黑白悬疑胶片质感' },
      });
      expect(updatedVideo.title).toBe('第一集：末班车（修订）');
      expect(updatedVideo.spec.resolution).toBe('480p');
      expect(updatedVideo.visualStyle).toEqual({
        mode: 'custom',
        name: '黑白悬疑',
        prompt: '高对比黑白悬疑胶片质感',
      });

      // 锁定画幅后，视频不能改成不同比例
      expect(() =>
        agent.updateVideo({
          videoId: updatedVideo.id,
          expectedRevision: updatedVideo.revision,
          aspectRatio: '16:9',
        }),
      ).toThrow(/锁定画幅/);

      // 删除视频
      const deletedVideo = await agent.deleteVideo({
        videoId: updatedVideo.id,
        expectedRevision: updatedVideo.revision,
      });
      expect(deletedVideo.deleted).toBe(true);
      expect(agent.getProject({ projectId: createdProject.id }).videoCount).toBe(0);

      // 删除项目
      const deletedProject = await agent.deleteProject({
        projectId: updatedProject.id,
        expectedRevision: updatedProject.revision,
      });
      expect(deletedProject.deleted).toBe(true);
      expect(() => agent.getProject({ projectId: updatedProject.id })).toThrow();
      expect(events.length).toBeGreaterThanOrEqual(6);
    });
  });
});
