import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job } from '../../src/shared/domain';
test('current ComfyUI routes all new task types and preserves already queued destinations', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      a = settings.saveComfyService({
        name: 'A',
        baseUrl: 'http://localhost:8188',
        headers: [],
        enabled: true,
      }),
      b = settings.saveComfyService({
        name: 'B',
        baseUrl: 'http://localhost:8189',
        headers: [],
        enabled: true,
      });
    const workflow = f.db.put('workflow', 'wf', {
      name: 'test',
      serviceId: a.id,
      outputType: 'video',
      promptProfileId: 'generic-video',
      enabled: true,
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      minSeconds: 1,
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 0,
    }).data;
    const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}),
      trial = () =>
        jobs.trial({
          projectId: f.project.id,
          workflowId: workflow.id,
          parameters: { prompt: 'forward' },
        });
    const queued = trial();
    expect(queued.snapshot.serviceId).toBe(a.id);
    settings.setActiveComfyService({ serviceId: b.id });
    expect(settings.list().activeComfyServiceId).toBe(b.id);
    expect(trial().snapshot.serviceId).toBe(b.id);
    const segment = f.projects.workspace(f.video.id).segments[0];
    f.projects.saveSegment({
      ...segment,
      generationMode: 'T2VA',
      plannedSeconds: 1,
      prompts: { zh: '向前', en: 'forward', submitLanguage: 'en', syncState: 'synced' },
    });
    expect(
      jobs.enqueue({ videoId: f.video.id, segmentIds: [segment.id], workflowId: workflow.id })[0]
        .snapshot.serviceId,
    ).toBe(b.id);
    f.db.put('workflow', 'image', { ...workflow, outputType: 'image' });
    f.projects.save({ ...f.project, imageWorkflowId: 'image' });
    const asset = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '场景',
      description: '',
      prompt: 'forest',
    });
    expect(jobs.generateAsset({ assetId: asset.id }).snapshot.serviceId).toBe(b.id);
    expect(f.db.require<Job>('job', queued.id).snapshot.serviceId).toBe(a.id);
    expect(f.db.require<any>('workflow', workflow.id).serviceId).toBe(a.id);
    settings.saveComfyService({ ...b, enabled: false });
    expect(() => trial()).toThrow();
    expect(() => settings.setActiveComfyService({ serviceId: b.id })).toThrow();
    settings.setActiveComfyService({});
    expect(settings.list().activeComfyServiceId).toBeUndefined();
    expect(trial().snapshot.serviceId).toBe(a.id);
  }));
