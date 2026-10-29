import { test, expect } from 'vitest';
import {
  resolveSelectableVideoGenerationTarget,
  resolveVideoGenerationSettings,
} from '../../src/shared/video-settings';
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

test('mode-specific defaults apply after video and project settings and before the global fallback', () => {
  const settings: any = {
    workflows: [{ id: 'default' }, { id: 'reference' }],
    generationDefaults: {
      videoWorkflowId: 'default',
      videoWorkflowIdsByMode: { Reference: 'reference' },
    },
  };
  expect(resolveVideoGenerationSettings({}, {}, settings, undefined, 'Reference').workflowId).toBe(
    'reference',
  );
  expect(resolveVideoGenerationSettings({}, {}, settings, undefined, 'T2VA').workflowId).toBe(
    'default',
  );
  expect(
    resolveVideoGenerationSettings(
      {},
      { videoWorkflowId: 'project' },
      settings,
      undefined,
      'Reference',
    ).workflowId,
  ).toBe('project');
  expect(
    resolveVideoGenerationSettings(
      { videoWorkflowId: 'video' },
      {},
      settings,
      undefined,
      'Reference',
    ).workflowId,
  ).toBe('video');
  expect(resolveVideoGenerationSettings({}, {}, settings, 'explicit', 'Reference').workflowId).toBe(
    'explicit',
  );
});

test('API video targets follow setting priority and an unavailable explicit target never falls back', () => {
  const apiTarget = {
    source: 'openai' as const,
    modelRef: { providerId: 'provider', modelId: 'video-model' },
  };
  const settings: any = {
    workflows: [{ id: 'legacy-workflow' }],
    providers: [],
    generationDefaults: {
      videoWorkflowId: 'legacy-workflow',
      videoGenerationByMode: { I2VA: apiTarget },
    },
  };
  expect(resolveVideoGenerationSettings({}, {}, settings, undefined, 'I2VA')).toMatchObject({
    target: apiTarget,
    workflowId: undefined,
    workflowSource: 'global',
  });
  expect(
    resolveVideoGenerationSettings(
      { videoGeneration: apiTarget } as any,
      { videoWorkflowId: 'legacy-workflow' },
      settings,
      undefined,
      'T2VA',
    ),
  ).toMatchObject({ target: apiTarget, workflowId: undefined, workflowSource: 'video' });
  expect(resolveVideoGenerationSettings({}, {}, settings, apiTarget as any, 'T2VA')).toMatchObject({
    target: apiTarget,
    workflow: undefined,
  });
});

test('generation selectors preselect compatible targets and never replace an unavailable binding', () => {
  const settings: any = {
    workflows: [
      {
        id: 'first-frame',
        name: '首帧工作流',
        enabled: true,
        outputType: 'video',
        modes: ['I2VA'],
        maxSeconds: 8,
        durationOptions: [],
        maxReferences: 1,
      },
    ],
    providers: [
      {
        id: 'provider',
        enabled: true,
        models: [
          {
            id: 'model',
            model: 'video-model',
            capabilities: ['video'],
            videoOptions: { modes: ['T2VA'] },
          },
        ],
      },
    ],
  };
  expect(
    resolveSelectableVideoGenerationTarget({}, {}, settings, undefined, 'T2VA')?.target,
  ).toEqual({ source: 'openai', modelRef: { providerId: 'provider', modelId: 'model' } });
  expect(
    resolveSelectableVideoGenerationTarget({}, {}, settings, undefined, 'I2VA')?.target,
  ).toEqual({ source: 'workflow', workflowId: 'first-frame' });
  expect(
    resolveSelectableVideoGenerationTarget(
      {},
      { videoWorkflowId: 'removed' },
      settings,
      undefined,
      'T2VA',
    ),
  ).toBeUndefined();
  expect(
    resolveSelectableVideoGenerationTarget(
      {},
      { videoWorkflowId: 'first-frame' },
      settings,
      undefined,
      'T2VA',
    )?.target,
  ).toEqual({ source: 'openai', modelRef: { providerId: 'provider', modelId: 'model' } });
});
