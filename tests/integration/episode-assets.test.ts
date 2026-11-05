import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { KeyframeService } from '../../src/features/storyboard/keyframe-service';
import { resolve } from 'node:path';

test('script alone prepares scoped assets; shared reuse pins versions and image jobs carry references', async () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({
        projectId: f.project.id,
        title: 'Episode',
        brief: 'Girl opens a letter',
      }),
      other = f.projects.createVideo({ projectId: f.project.id, title: 'Other' });
    const settings = new SettingsService(f.db, f.assets.media.root, {
        get: () => '',
        set: () => {},
      }),
      author = new AuthoringService(f.db, f.projects, settings, {} as any);
    author.save({
      videoId: video.id,
      stage: 'script',
      content: 'Girl opens a letter in the classroom.',
    });
    author.save({
      videoId: video.id,
      stage: 'assets',
      content: [{ name: 'Girl', type: 'character', description: 'A girl', prompt: 'portrait' }],
    });
    author.confirm({ videoId: video.id, stage: 'assets' });
    const scoped = f.projects.workspace(video.id).assets.find((a) => a.name === 'Girl')!;
    expect(scoped.videoId).toBe(video.id);
    expect(f.assets.list(f.project.id).assets).toHaveLength(0);
    expect(f.projects.workspace(other.id).assets).not.toContainEqual(scoped);
    const shared = f.assets.create({
        projectId: f.project.id,
        type: 'scene',
        name: 'Classroom',
        description: 'classroom',
        prompt: 'room',
      }),
      v = await f.assets.addVersion(shared.id, resolve('tests/fixtures/visuals/forest.png'));
    const local = f.assets.create({
      ...shared,
      videoId: video.id,
      sourceAssetVersionId: v.id,
      adoptedVersionId: v.id,
    });
    await f.assets.addVersion(shared.id, resolve('tests/fixtures/visuals/forest.png'));
    expect(local.adoptedVersionId).toBe(v.id);
    const service = settings.saveComfyService({
      name: 'Mock',
      baseUrl: 'http://localhost:9999',
      headers: [],
      enabled: true,
    });
    const wf = new WorkflowService(f.db).save({
      name: 'Images',
      serviceId: service.id,
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: { text: '', image: '' } } },
      mappings: [
        { source: 'prompt', nodeId: '1', input: 'text' },
        { source: 'firstFrame', nodeId: '1', input: 'image' },
      ],
      outputNodes: ['1'],
      maxReferences: 1,
    });
    f.projects.save({ ...f.project, imageWorkflowId: wf.id });
    const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}),
      job = jobs.generateAsset({ assetId: local.id });
    expect(job.videoId).toBe(video.id);
    expect(job.snapshot.references[0].assetVersionId).toBe(v.id);
    expect(job.snapshot.videoSpec).toEqual(video.spec);
    expect(() => jobs.generateAsset({ assetId: scoped.id, videoId: other.id })).toThrow();
    const otherSegment = f.projects.workspace(other.id).segments[0],
      privateVersion = await f.assets.addVersion(
        scoped.id,
        resolve('tests/fixtures/visuals/forest.png'),
      );
    expect(() =>
      f.projects.saveSegment({
        ...otherSegment,
        references: [{ assetVersionId: privateVersion.id, role: 'first_frame', slot: 0 }],
      }),
    ).toThrow(expect.objectContaining({ code: 'PROJECT_MISMATCH' }));
    const published = f.assets.share({ assetId: local.id, expectedRevision: local.revision });
    expect(published.videoId).toBeUndefined();
    expect(published.id).toBe(local.id);
    expect(published.originVideoId).toBe(video.id);
    expect(published.adoptedVersionId).toBe(v.id);
    expect(f.assets.list(f.project.id).assets.map((a) => a.id)).toContain(published.id);
  }));

test('the Shot 1 first frame of each segment becomes its first frame and long segments are not split', async () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({
        projectId: f.project.id,
        title: 'Episode',
        brief: 'Two shots',
      }),
      settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} }),
      author = new AuthoringService(f.db, f.projects, settings, {} as any),
      board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
    const comfy = settings.saveComfyService({
      name: 'Mock',
      baseUrl: 'http://localhost:9999',
      headers: [],
      enabled: true,
    });
    const wf = new WorkflowService(f.db).save({
      name: 'Video',
      serviceId: comfy.id,
      outputType: 'video',
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 5,
      modes: ['T2VA', 'I2VA'],
    });
    f.projects.save({ ...f.project, videoWorkflowId: wf.id });
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [
        { title: 'First', description: 'opens letter', seconds: 8 },
        { title: 'Second', description: 'looks outside', seconds: 3 },
      ],
    });
    const keyframes = new KeyframeService(f.db, board, f.assets, {} as any);
    const shots = board.get({ videoId: video.id }).shots;
    for (const shot of shots) {
      // 每段的 Shot 1 从一张截取画面选关键帧并设为首帧。
      const captured = f.assets.create({
        projectId: f.project.id,
        videoId: video.id,
        type: 'frame',
        name: `${shot.title} 首帧`,
        description: '',
      });
      const v = await f.assets.addVersion(
        captured.id,
        resolve('tests/fixtures/visuals/forest.png'),
      );
      const target = () => ({
        videoId: video.id,
        shotId: shot.id,
        beatId: shot.shots[0].id,
        expectedRevision: f.projects.workspace(video.id).video.revision,
      });
      await keyframes.pickKeyframeVersion({ ...target(), versionId: v.id });
      keyframes.setFirstFrame({ ...target(), enabled: true });
    }
    board.get({ videoId: video.id });
    const w = f.projects.workspace(video.id);
    // 一个分镜段对应一次生成：超过工作流上限的 8 秒段不再自动切分，由生成前校验提示。
    expect(w.segments.map((s) => s.plannedSeconds)).toEqual([8, 3]);
    expect(w.segments.map((s) => s.generationMode)).toEqual(['I2VA', 'I2VA']);
    expect(w.segments.map((s) => s.references.map((r) => r.role))).toEqual([
      ['first_frame'],
      ['first_frame'],
    ]);
    expect(w.segments[0].references[0].assetVersionId).not.toBe(
      w.segments[1].references[0].assetVersionId,
    );
    const current = board.get({ videoId: video.id });
    board.save({
      videoId: video.id,
      expectedRevision: f.projects.workspace(video.id).video.revision,
      shots: current.shots.map((s, i) => (i === 0 ? { ...s, description: 'changed shot' } : s)),
    });
    // 内容变化后原地更新同一段落，提示词需重新编写后才能确认。
    const changed = f.projects.workspace(video.id).segments[0];
    expect(changed.id).toBe(w.segments[0].id);
    expect(changed.description).toBe('changed shot');
    expect(() =>
      author.confirm({ videoId: video.id, stage: 'plan', segmentIds: [changed.id] }),
    ).toThrow(expect.objectContaining({ code: 'EMPTY_PROMPT' }));
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [{ title: 'Fresh', description: 'newly planned shot', seconds: 2 }],
    });
    board.get({ videoId: video.id });
    expect(f.projects.workspace(video.id).segments[0].description).toBe('newly planned shot');
  }));
