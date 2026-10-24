import { test, expect } from 'vitest';
import { resolveVideoGenerationSettings } from '../../src/shared/video-settings';
test('video settings inherit each field independently and never silently replace an explicit missing workflow', () => {
  const workflows: any = [
      { id: 'global', promptProfileId: 'h3' },
      { id: 'project', promptProfileId: 'h3' },
      { id: 'video', promptProfileId: 'h3' },
    ],
    settings: any = {
      workflows,
      generationDefaults: { videoWorkflowId: 'global', promptProfileId: 'h3' },
    },
    project: any = { videoWorkflowId: 'project', promptProfileId: 'generic-video' },
    video: any = {};
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'project',
    profileId: 'generic-video',
    workflowSource: 'project',
    profileSource: 'project',
  });
  video.videoWorkflowId = 'video';
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'video',
    profileId: 'generic-video',
  });
  video.promptProfileId = 'h3';
  expect(resolveVideoGenerationSettings(video, project, settings).profileSource).toBe('video');
  delete video.videoWorkflowId;
  delete video.promptProfileId;
  delete project.videoWorkflowId;
  delete project.promptProfileId;
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'global',
    profileId: 'h3',
    workflowSource: 'global',
  });
  settings.generationDefaults = { videoWorkflowId: 'global' };
  expect(resolveVideoGenerationSettings(video, project, settings).profileId).toBe('h3');
  video.videoWorkflowId = 'removed';
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'removed',
    workflow: undefined,
  });
});
