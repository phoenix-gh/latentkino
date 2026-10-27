import { test, expect } from 'vitest';
import { resolveVideoGenerationSettings } from '../../src/shared/video-settings';
test('video settings inherit the workflow and never silently replace an explicit missing workflow', () => {
  const workflows: any = [{ id: 'global' }, { id: 'project' }, { id: 'video' }],
    settings: any = { workflows, generationDefaults: { videoWorkflowId: 'global' } },
    project: any = { videoWorkflowId: 'project' },
    video: any = {};
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'project',
    workflowSource: 'project',
  });
  video.videoWorkflowId = 'video';
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'video',
    workflowSource: 'video',
  });
  delete video.videoWorkflowId;
  delete project.videoWorkflowId;
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'global',
    workflowSource: 'global',
  });
  video.videoWorkflowId = 'removed';
  expect(resolveVideoGenerationSettings(video, project, settings)).toMatchObject({
    workflowId: 'removed',
    workflow: undefined,
  });
});
