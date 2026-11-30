import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { createRouter } from '../../src/runner/router';
import { isAllowedMethod } from '../../src/shared/api';
import type { Job } from '../../src/shared/domain';

test.each(['free', 'storyboard'] as const)(
  '%s 分镜按修订编辑，单段可独立提交并保留其他段落',
  async (productionMode) =>
    withContinuousFixture(async (fixture) => {
      const events: unknown[] = [];
      const app = createRouter(fixture.db, join(fixture.root, 'media'), Buffer.alloc(32), (event) =>
        events.push(event),
      );
      const agent = app.routes.agent;
      for (const method of [
        'getVideoStoryboard',
        'saveStoryboardShot',
        'saveSegmentVideoPrompt',
        'submitSegmentVideo',
        'getSegmentVideoJob',
      ]) {
        expect(isAllowedMethod('agent.' + method)).toBe(true);
      }
      const video = app.projects.createVideo({
        projectId: fixture.project.id,
        title: '本集',
        productionMode,
      });
      const videoId = video.id;
      const readBoard = () => agent.getVideoStoryboard({ videoId });
      expect(() => agent.getVideoStoryboard({ videoId: fixture.video.id })).toThrow();
      const first = agent.saveStoryboardShot({
        videoId,
        expectedRevision: readBoard().videoRevision,
        title: '开场',
        description: '海边日出',
      });
      const second = agent.saveStoryboardShot({
        videoId,
        expectedRevision: first.videoRevision,
        title: '结尾',
      });
      const initial = readBoard();
      expect(() =>
        agent.saveStoryboardShot({
          videoId,
          shotId: first.shotId,
          expectedRevision: first.videoRevision,
          title: '已过期',
        }),
      ).toThrow(/重新载入/);
      expect(() =>
        agent.saveStoryboardShot({
          videoId,
          shotId: second.shotId,
          expectedRevision: second.videoRevision,
          beats: [{ start: 1, end: 3, text: '不连续' }],
        }),
      ).toThrow(/0 秒/);
      expect(() =>
        agent.saveStoryboardShot({
          videoId,
          shotId: second.shotId,
          expectedRevision: second.videoRevision,
          referenceVersionIds: [randomUUID()],
        }),
      ).toThrow();
      agent.saveStoryboardShot({
        videoId,
        shotId: second.shotId,
        expectedRevision: second.videoRevision,
        position: 0,
        beats: [{ id: initial.shots[1].shots[0].id, start: 0, end: 2, text: '退潮' }],
      });
      const board = readBoard();
      expect(board.shots.map((shot) => shot.id)).toEqual([second.shotId, first.shotId]);
      expect(board.shots[1].shots).toEqual(initial.shots[0].shots);
      expect(board.shots[0]).toMatchObject({
        seconds: 2,
        shots: [{ id: initial.shots[1].shots[0].id, start: 0, end: 2, text: '退潮' }],
      });
      const segment = board.shots[1].segments[0];
      const scope = { videoId, segmentId: segment.id };
      expect(() =>
        agent.saveSegmentVideoPrompt({
          ...scope,
          videoId: fixture.video.id,
          expectedRevision: segment.revision,
          language: 'en',
          prompt: 'Other',
        }),
      ).toThrow();
      const chinese = agent.saveSegmentVideoPrompt({
        ...scope,
        expectedRevision: segment.revision,
        language: 'zh',
        prompt: '日出',
      });
      const english = agent.saveSegmentVideoPrompt({
        ...scope,
        expectedRevision: chinese.revision,
        language: 'en',
        prompt: 'Sunrise on the beach.',
      });
      expect(english.prompts).toMatchObject({
        zh: '日出',
        en: 'Sunrise on the beach.',
        submitLanguage: 'en',
      });
      expect(() =>
        agent.saveSegmentVideoPrompt({
          ...scope,
          expectedRevision: chinese.revision,
          language: 'en',
          prompt: 'stale',
        }),
      ).toThrow(/重新读取/);
      const submit = { ...scope, expectedRevision: english.revision };
      expect(fixture.db.list('job')).toHaveLength(0);
      const workflow = app.routes.workflows.save({
        name: '隔离视频工作流',
        serviceId: app.settings.list().services[0].id,
        outputType: 'video',
        modes: ['T2VA'],
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        mappings: [],
        maxSeconds: 2,
      });
      // 确认段落后若入队失败，修订号和阶段状态都应回滚，修改配置后可重试。
      const before = readBoard();
      await expect(agent.submitSegmentVideo(submit)).rejects.toThrow(/段落时长/);
      expect(readBoard()).toEqual(before);
      expect(fixture.db.list('job')).toHaveLength(0);
      app.routes.workflows.save({ ...workflow, maxSeconds: 10 });
      const job = await agent.submitSegmentVideo(submit);
      expect(agent.getSegmentVideoJob({ videoId, jobId: job.jobId })).toMatchObject({
        ...scope,
        status: 'created',
        results: [],
      });
      expect(fixture.db.require<Job>('job', job.jobId).snapshot.prompt).toBe(
        'Sunrise on the beach.',
      );
      expect(
        app.projects
          .workspace(videoId)
          .segments.find((item) => item.id === board.shots[0].segments[0].id)?.confirmedRevision,
      ).toBeUndefined();
      await expect(agent.submitSegmentVideo(submit)).rejects.toThrow(/重新读取/);
      const current = readBoard().shots[1].segments[0];
      await expect(
        agent.submitSegmentVideo({ ...scope, expectedRevision: current.revision }),
      ).rejects.toThrow(/已有任务/);
      expect(fixture.db.list('job')).toHaveLength(1);
      expect(() =>
        agent.getSegmentVideoJob({ videoId: fixture.video.id, jobId: job.jobId }),
      ).toThrow();
      const queuedJob = fixture.db.require<Job>('job', job.jobId);
      fixture.db.put(
        'job',
        queuedJob.id,
        { ...queuedJob, status: 'failed', error: '测试服务拒绝任务' },
        queuedJob.revision,
      );
      expect(agent.getSegmentVideoJob({ videoId, jobId: queuedJob.id })).toMatchObject({
        status: 'failed',
        error: '测试服务拒绝任务',
        results: [],
      });
      // 任务成功后，agent 可直接采用生成的视频结果。
      const latestJob = fixture.db.require<Job>('job', job.jobId);
      fixture.db.put(
        'job',
        latestJob.id,
        { ...latestJob, status: 'succeeded', error: undefined },
        latestJob.revision,
      );
      const resultRecord = fixture.db.put(
        'result',
        randomUUID(),
        {
          jobId: latestJob.id,
          videoId,
          segmentId: scope.segmentId,
          projectId: fixture.project.id,
          fileId: randomUUID(),
          info: { width: 320, height: 180, fps: 24, durationSeconds: 4, hasAudio: true },
        },
        0,
        latestJob.id,
      ).data as { id: string };
      const adopted = await agent.adoptSegmentVideo({
        videoId,
        segmentId: scope.segmentId,
        resultId: resultRecord.id,
      });
      expect(adopted).toMatchObject({
        videoId,
        segmentId: scope.segmentId,
        adoptedResultId: resultRecord.id,
        continuityState: 'confirmed',
      });
      expect(readBoard().shots[1].segments[0].adoptedResultId).toBe(resultRecord.id);
      expect(events).toContainEqual({ type: 'agent.storyboard.updated', entityId: videoId });
    }),
);
