import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job } from '../../src/shared/domain';

test('workflows can be saved without a service and require a default only when executing', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const workflows = new WorkflowService(fixture.db);
    const workflow = workflows.save({
      name: '继承默认',
      outputType: 'video',
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
    });
    expect(workflow.serviceId).toBeUndefined();
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    expect(() =>
      jobs.trial({
        projectId: fixture.project.id,
        workflowId: workflow.id,
        parameters: { prompt: 'forward' },
      }),
    ).toThrow(/默认.*ComfyUI|ComfyUI.*默认/);
    expect(() => workflows.save({ ...workflow, serviceId: 'missing' })).toThrow();
  }));

test('trial override wins over workflow service and default; queued tasks keep their destinations', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const first = settings.saveComfyService({
      name: 'A',
      baseUrl: 'http://localhost:8188',
      headers: [],
      enabled: true,
    });
    const second = settings.saveComfyService({
      name: 'B',
      baseUrl: 'http://localhost:8189',
      headers: [],
      enabled: true,
    });
    const workflows = new WorkflowService(fixture.db);
    const workflow = workflows.save({
      name: '继承默认',
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      maxReferences: 0,
    });
    const pinned = workflows.save({
      ...workflow,
      id: undefined,
      revision: undefined,
      name: '固定 A',
      serviceId: first.id,
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    const trial = (workflowId = workflow.id, serviceId?: string) =>
      jobs.trial({
        projectId: fixture.project.id,
        workflowId,
        serviceId,
        parameters: { prompt: 'forward' },
      });
    settings.setActiveComfyService({ serviceId: first.id });
    const queued = trial();
    settings.setActiveComfyService({ serviceId: second.id });
    expect(trial().snapshot.serviceId).toBe(second.id);
    expect(trial(pinned.id).snapshot.serviceId).toBe(first.id);
    expect(trial(pinned.id, second.id).snapshot.serviceId).toBe(second.id);
    expect(settings.list().activeComfyServiceId).toBe(second.id);
    expect(fixture.db.require<Job>('job', queued.id).snapshot.serviceId).toBe(first.id);
    expect(fixture.db.require<Job>('job', queued.id).snapshot.execution?.baseUrl).toBe(
      first.baseUrl,
    );
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    fixture.projects.saveSegment({
      ...segment,
      generationMode: 'T2VA',
      plannedSeconds: 1,
      prompts: { zh: '向前', en: 'forward', submitLanguage: 'en', syncState: 'synced' },
    });
    expect(
      jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        workflowId: pinned.id,
      })[0].snapshot.serviceId,
    ).toBe(first.id);
    const imageWorkflow = workflows.save({
      ...workflow,
      id: undefined,
      revision: undefined,
      outputType: 'image',
    });
    fixture.projects.save({ ...fixture.project, imageWorkflowId: imageWorkflow.id });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '场景',
      description: '',
      prompt: 'forest',
    });
    expect(jobs.generateAsset({ assetId: asset.id }).snapshot.serviceId).toBe(second.id);
    settings.saveComfyService({ ...first, enabled: false });
    expect(() => trial(pinned.id)).toThrow();
    expect(trial().snapshot.serviceId).toBe(second.id);
    expect(() => trial(workflow.id, first.id)).toThrow();
    settings.setActiveComfyService({});
    expect(() => trial()).toThrow();
  }));

test('video jobs ignore runtime service overrides and retain their configured destinations', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const workflowService = settings.saveComfyService({
      name: 'A',
      baseUrl: 'http://localhost:8188',
      headers: [],
      enabled: true,
    });
    const defaultService = settings.saveComfyService({
      name: 'B',
      baseUrl: 'http://localhost:8189',
      headers: [],
      enabled: true,
    });
    const staleOverrideService = settings.saveComfyService({
      name: 'C',
      baseUrl: 'http://localhost:8190',
      headers: [],
      enabled: true,
    });
    const workflows = new WorkflowService(fixture.db);
    const inheritedWorkflow = workflows.save({
      name: '继承默认',
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      maxReferences: 0,
    });
    const pinnedWorkflow = workflows.save({
      ...inheritedWorkflow,
      id: undefined,
      revision: undefined,
      name: '固定 A',
      serviceId: workflowService.id,
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    fixture.projects.saveSegment({
      ...segment,
      generationMode: 'T2VA',
      plannedSeconds: 1,
      prompts: { zh: '向前', en: 'forward', submitLanguage: 'en', syncState: 'synced' },
    });
    settings.setActiveComfyService({ serviceId: defaultService.id });
    // 旧调用方可能仍携带本次覆盖；视频任务只使用工作流绑定或当前默认服务。
    const staleRequest = {
      videoId: fixture.video.id,
      segmentIds: [segment.id],
      serviceId: staleOverrideService.id,
    };
    const [pinnedJob] = jobs.enqueue({ ...staleRequest, workflowId: pinnedWorkflow.id });
    expect(pinnedJob.snapshot.serviceId).toBe(workflowService.id);
    expect(pinnedJob.snapshot.execution?.baseUrl).toBe(workflowService.baseUrl);
    fixture.db.put('job', pinnedJob.id, { ...pinnedJob, status: 'failed' }, pinnedJob.revision);
    const [inheritedJob] = jobs.enqueue({ ...staleRequest, workflowId: inheritedWorkflow.id });
    expect(inheritedJob.snapshot.serviceId).toBe(defaultService.id);
    expect(inheritedJob.snapshot.execution?.baseUrl).toBe(defaultService.baseUrl);
    expect(settings.list().activeComfyServiceId).toBe(defaultService.id);

    settings.setActiveComfyService({ serviceId: staleOverrideService.id });
    expect(fixture.db.require<Job>('job', pinnedJob.id).snapshot.serviceId).toBe(
      workflowService.id,
    );
    expect(fixture.db.require<Job>('job', pinnedJob.id).snapshot.execution?.baseUrl).toBe(
      workflowService.baseUrl,
    );
    expect(fixture.db.require<Job>('job', inheritedJob.id).snapshot.serviceId).toBe(
      defaultService.id,
    );
    expect(fixture.db.require<Job>('job', inheritedJob.id).snapshot.execution?.baseUrl).toBe(
      defaultService.baseUrl,
    );
  }));
