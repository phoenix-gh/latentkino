import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { GenerationService } from '../../src/features/jobs/service';
import { resolveStoredVideoSettings } from '../../src/features/settings/video-settings';
test('persisted video/project/global defaults drive real prompts and job snapshots without editing shared workflows', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    f.db.put('comfy_service', 'svc', {
      name: '隔离服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const workflow = (id: string) =>
      f.db.put('workflow', id, {
        name: id,
        enabled: true,
        outputType: 'video',
        serviceId: 'svc',
        modes: ['T2VA'],
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
        template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '' } } },
        mappings: [],
        outputNodes: ['1'],
        continuation: false,
      }).data;
    workflow('global');
    workflow('project');
    const shared = workflow('video');
    settings.setGenerationDefaults({ videoWorkflowId: 'global' });
    expect(() =>
      settings.setGenerationDefaults({ videoWorkflowIdsByMode: { Reference: 'global' } }),
    ).toThrow(expect.objectContaining({ code: 'MODE_MISMATCH' }));
    settings.setGenerationDefaults({
      videoWorkflowId: 'global',
      videoWorkflowIdsByMode: { T2VA: 'video' },
    });
    expect(settings.list().generationDefaults?.videoWorkflowIdsByMode).toEqual({ T2VA: 'video' });
    expect(resolveStoredVideoSettings(f.db, f.video, f.project, undefined, 'T2VA').workflowId).toBe(
      'video',
    );
    expect(resolveStoredVideoSettings(f.db, f.video, f.project)).toMatchObject({
      workflowId: 'global',
    });
    const project = f.projects.save({ ...f.project, videoWorkflowId: 'project' });
    const configured = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      videoWorkflowId: 'video',
    });
    const author = new ContinuousAuthoringService(
      f.db,
      f.projects,
      settings,
      { generate: async () => JSON.stringify({ zh: '向前', en: 'Move forward' }) } as any,
      f.assets,
    );
    // 首段只写中文描述，不带任何模型写法。
    const preview = await author.preview({ videoId: configured.id, operation: 'continuous:first' });
    expect(preview.messages[0].content).not.toContain('MiniMax H3');
    const segment = f.projects.workspace(configured.id).segments[0];
    f.projects.saveSegment({
      ...segment,
      generationMode: 'T2VA',
      plannedSeconds: 5,
      prompts: { zh: '向前', en: 'Move forward', syncState: 'synced', submitLanguage: 'en' },
    });
    const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}).enqueue({
      videoId: configured.id,
      segmentIds: [segment.id],
    });
    expect(jobs[0].snapshot.workflow).toMatchObject({ id: 'video' });
    expect(f.db.require('workflow', 'video')).toEqual(shared);
    const sibling = f.projects.createVideo({
      projectId: project.id,
      title: 'Sibling',
      productionMode: 'continuous',
    });
    expect(resolveStoredVideoSettings(f.db, sibling, project)).toMatchObject({
      workflowId: 'project',
    });
    const current = f.projects.workspace(configured.id).video;
    const cleared = f.projects.saveGenerationSettings({
      videoId: configured.id,
      expectedRevision: current.revision,
    });
    expect(resolveStoredVideoSettings(f.db, cleared, project)).toMatchObject({
      workflowId: 'project',
    });
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: configured.id,
        expectedRevision: configured.revision,
        videoWorkflowId: 'video',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  }));

test('video settings save ratio with overrides and reject locked project changes atomically', async () =>
  withContinuousFixture(async (f) => {
    const changed = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      aspectRatio: '9:16',
      visualStyle: { mode: 'none' },
    });
    expect(changed.spec).toMatchObject({ aspectRatio: '9:16', width: 90, height: 160 });
    expect(changed.brief).toBe(f.video.brief);
    expect(changed.visualStyle).toEqual({ mode: 'none' });
    const project = f.projects.save({ ...f.project, ratioLocked: true });
    const current = f.projects.workspace(changed.id).video;
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: changed.id,
        expectedRevision: current.revision,
        aspectRatio: '1:1',
        visualStyle: { mode: 'inherit' },
      }),
    ).toThrow(expect.objectContaining({ code: 'RATIO_LOCKED' }));
    expect(f.projects.workspace(changed.id).video).toMatchObject({
      spec: project.defaultSpec,
      visualStyle: { mode: 'none' },
      revision: current.revision,
    });
  }));

test('appearance-only saves preserve existing generation bindings even when their targets were removed', async () =>
  withContinuousFixture(async (fixture) => {
    const legacyBindings = {
      videoWorkflowId: 'removed-default',
      videoWorkflowIdsByMode: { I2VA: 'removed-image' },
      videoGeneration: { source: 'workflow' as const, workflowId: 'removed-default' },
      videoGenerationByMode: {
        T2VA: { source: 'workflow' as const, workflowId: 'removed-text' },
      },
    };
    const video = fixture.db.put('video', fixture.video.id, {
      ...fixture.video,
      ...legacyBindings,
    }).data;
    const styled = fixture.projects.saveGenerationSettings({
      videoId: video.id,
      expectedRevision: video.revision,
      visualStyle: { mode: 'none' },
    });
    expect(styled).toMatchObject({ ...legacyBindings, visualStyle: { mode: 'none' } });
    const resized = fixture.projects.saveGenerationSettings({
      videoId: styled.id,
      expectedRevision: styled.revision,
      aspectRatio: '9:16',
    });
    expect(resized).toMatchObject({ ...legacyBindings, spec: { aspectRatio: '9:16' } });
  }));
