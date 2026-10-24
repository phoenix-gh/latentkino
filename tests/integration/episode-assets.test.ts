import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { StoryboardService } from '../../src/features/storyboard/service';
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

test('stable storyboard images become only their own shot first frame when the shot is split', async () =>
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
    const shots = board.get({ videoId: video.id }).shots;
    for (const shot of shots) {
      const a = board.imageAsset({ videoId: video.id, shotId: shot.id }),
        v = await f.assets.addVersion(a.id, resolve('tests/fixtures/visuals/forest.png'));
      board.adopt({
        videoId: video.id,
        shotId: shot.id,
        versionId: v.id,
        expectedRevision: f.projects.workspace(video.id).video.revision,
      });
    }
    await author.generate({ videoId: video.id, stage: 'plan' });
    const w = f.projects.workspace(video.id);
    expect(w.segments).toHaveLength(3);
    expect(w.segments[0].shotId).toBe(w.segments[1].shotId);
    expect(w.segments[2].shotId).not.toBe(w.segments[1].shotId);
    expect(w.segments.map((s) => s.references.length)).toEqual([1, 0, 1]);
    expect(w.segments[0].references[0].assetVersionId).not.toBe(
      w.segments[2].references[0].assetVersionId,
    );
    expect(w.segments[1].planSource?.partIndex).toBe(1);
    expect(w.segments[2].planSource?.partIndex).toBe(0);
    const current = board.get({ videoId: video.id });
    board.save({
      videoId: video.id,
      expectedRevision: f.projects.workspace(video.id).video.revision,
      shots: current.shots.map((s, i) => (i === 0 ? { ...s, description: 'changed shot' } : s)),
    });
    expect(() =>
      author.confirm({ videoId: video.id, stage: 'plan', segmentIds: [w.segments[0].id] }),
    ).toThrow(expect.objectContaining({ code: 'STORYBOARD_CHANGED' }));
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [{ title: 'Fresh', description: 'newly planned shot', seconds: 2 }],
    });
    await author.generate({ videoId: video.id, stage: 'plan' });
    expect(f.projects.workspace(video.id).segments[0].description).toBe('newly planned shot');
  }));
