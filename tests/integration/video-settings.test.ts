import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { GenerationService } from '../../src/features/jobs/service';
import { resolveStoredVideoSettings } from '../../src/features/settings/video-settings';
test('persisted video/project/global defaults drive real prompts and job snapshots without editing shared workflows', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    const workflow = (id: string) =>
      f.db.put('workflow', id, {
        name: id,
        enabled: true,
        outputType: 'video',
        serviceId: 'svc',
        modes: ['T2VA'],
        promptProfileId: 'h3',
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
    settings.setGenerationDefaults({ videoWorkflowId: 'global', promptProfileId: 'generic-video' });
    expect(resolveStoredVideoSettings(f.db, f.video, f.project)).toMatchObject({
      workflowId: 'global',
      profileId: 'generic-video',
    });
    const project = f.projects.save({
      ...f.project,
      videoWorkflowId: 'project',
      promptProfileId: 'h3',
    });
    const configured = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      videoWorkflowId: 'video',
      promptProfileId: 'generic-video',
    });
    new PromptPresetService(f.db).initializeVideo(configured.id);
    const author = new ContinuousAuthoringService(
      f.db,
      f.projects,
      settings,
      { generate: async () => JSON.stringify({ zh: '向前', en: 'Move forward' }) } as any,
      f.assets,
    );
    const preview = await author.preview({ videoId: configured.id, operation: 'continuous:first' });
    expect(preview.template.profileId).toBe('generic-video');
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
    expect(jobs[0].snapshot.workflow).toMatchObject({
      id: 'video',
      promptProfileId: 'generic-video',
    });
    expect(f.db.require('workflow', 'video')).toEqual(shared);
    const sibling = f.projects.createVideo({
      projectId: project.id,
      title: 'Sibling',
      productionMode: 'continuous',
    });
    expect(resolveStoredVideoSettings(f.db, sibling, project)).toMatchObject({
      workflowId: 'project',
      profileId: 'h3',
    });
    const current = f.projects.workspace(configured.id).video;
    const cleared = f.projects.saveGenerationSettings({
      videoId: configured.id,
      expectedRevision: current.revision,
    });
    expect(resolveStoredVideoSettings(f.db, cleared, project)).toMatchObject({
      workflowId: 'project',
      profileId: 'h3',
    });
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: configured.id,
        expectedRevision: configured.revision,
        promptProfileId: 'h3',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  }));

test('video settings save ratio with overrides and reject locked project changes atomically', async () =>
  withContinuousFixture(async (f) => {
    const changed = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      aspectRatio: '9:16',
      promptProfileId: 'generic-video',
    });
    expect(changed.spec).toMatchObject({ aspectRatio: '9:16', width: 90, height: 160 });
    expect(changed.brief).toBe(f.video.brief);
    expect(changed.promptProfileId).toBe('generic-video');
    const project = f.projects.save({ ...f.project, ratioLocked: true });
    const current = f.projects.workspace(changed.id).video;
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: changed.id,
        expectedRevision: current.revision,
        aspectRatio: '1:1',
        promptProfileId: 'h3',
      }),
    ).toThrow(expect.objectContaining({ code: 'RATIO_LOCKED' }));
    expect(f.projects.workspace(changed.id).video).toMatchObject({
      spec: project.defaultSpec,
      promptProfileId: 'generic-video',
      revision: current.revision,
    });
  }));
