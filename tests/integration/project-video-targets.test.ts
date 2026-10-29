import { expect, test } from 'vitest';
import type { Project, Video, VideoGenerationTarget } from '../../src/shared/domain';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';

test('project saves validate video targets without revalidating an unrelated legacy workflow', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '模型提供商',
      baseUrl: 'http://127.0.0.1:1/v1',
      enabled: true,
      headers: [],
      models: [
        { id: 'video', name: '视频', model: 'video', capabilities: ['video'], timeoutMs: 1000 },
        { id: 'text', name: '文本', model: 'text', capabilities: ['text'], timeoutMs: 1000 },
      ],
    });
    const textTarget: VideoGenerationTarget = {
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'text' },
    };
    const videoTarget: VideoGenerationTarget = {
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'video' },
    };
    const project = fixture.db.put(
      'project',
      fixture.project.id,
      { ...fixture.project, videoWorkflowId: 'removed-legacy-workflow' },
      fixture.project.revision,
    ).data as Project;
    expect(() =>
      fixture.projects.save({ ...project, name: '非法默认模型', videoGeneration: textTarget }),
    ).toThrow(expect.objectContaining({ code: 'VIDEO_MODEL_UNAVAILABLE' }));
    expect(() =>
      fixture.projects.save({ ...project, videoGenerationByMode: { FL2VA: videoTarget } }),
    ).toThrow(expect.objectContaining({ code: 'MODE_MISMATCH' }));
    expect(fixture.db.require<Project>('project', project.id).revision).toBe(project.revision);
    const renamed = fixture.projects.save({ ...project, name: '仅修改名称' });
    expect(renamed.videoWorkflowId).toBe('removed-legacy-workflow');
    const configured = fixture.projects.save({
      ...renamed,
      videoGeneration: videoTarget,
      videoGenerationByMode: { I2VA: videoTarget },
    });
    expect(configured).toMatchObject({
      videoGeneration: videoTarget,
      videoGenerationByMode: { I2VA: videoTarget },
      videoWorkflowId: 'removed-legacy-workflow',
    });
  }));

test('workflow deletion detaches project, video and global bindings while preserving unrelated targets', async () =>
  withContinuousFixture(async (fixture) => {
    const workflows = new WorkflowService(fixture.db);
    const removedWorkflow = workflows.save({
      name: '待移除',
      outputType: 'video',
      modes: ['T2VA', 'I2VA'],
      mappings: [],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    });
    const retainedWorkflow = workflows.save({
      name: '保留',
      outputType: 'video',
      modes: ['T2VA'],
      mappings: [],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    });
    const removedTarget: VideoGenerationTarget = {
      source: 'workflow',
      workflowId: removedWorkflow.id,
    };
    const retainedTarget: VideoGenerationTarget = {
      source: 'workflow',
      workflowId: retainedWorkflow.id,
    };
    const apiTarget: VideoGenerationTarget = {
      source: 'openai',
      modelRef: { providerId: 'api', modelId: 'video' },
    };
    const project = fixture.db.put(
      'project',
      fixture.project.id,
      {
        ...fixture.project,
        imageWorkflowId: retainedWorkflow.id,
        imageGeneration: retainedTarget,
        videoGeneration: removedTarget,
        videoGenerationByMode: { T2VA: removedTarget, I2VA: apiTarget },
        videoWorkflowIdsByMode: { T2VA: removedWorkflow.id, I2VA: retainedWorkflow.id },
      },
      fixture.project.revision,
    ).data as Project;
    fixture.db.put(
      'video',
      fixture.video.id,
      {
        ...fixture.video,
        videoWorkflowId: removedWorkflow.id,
        videoGeneration: removedTarget,
        videoWorkflowIdsByMode: { T2VA: removedWorkflow.id, I2VA: retainedWorkflow.id },
        videoGenerationByMode: { T2VA: removedTarget, I2VA: apiTarget },
      },
      fixture.video.revision,
    );
    fixture.db.put('preference', 'generation-defaults', {
      value: {
        videoWorkflowId: removedWorkflow.id,
        videoGeneration: removedTarget,
        videoWorkflowIdsByMode: { T2VA: removedWorkflow.id, I2VA: retainedWorkflow.id },
        videoGenerationByMode: { T2VA: removedTarget, I2VA: apiTarget },
      },
    });
    workflows.remove({ workflowId: removedWorkflow.id, revision: removedWorkflow.revision });
    const detached = fixture.db.require<Project>('project', project.id);
    expect(detached.videoGeneration).toBeUndefined();
    expect(detached.videoGenerationByMode).toEqual({ I2VA: apiTarget });
    expect(detached.videoWorkflowIdsByMode).toEqual({ I2VA: retainedWorkflow.id });
    expect(detached.imageWorkflowId).toBe(retainedWorkflow.id);
    expect(detached.imageGeneration).toEqual(retainedTarget);
    const video = fixture.db.require<Video>('video', fixture.video.id);
    expect(video.videoWorkflowId).toBeUndefined();
    expect(video.videoGeneration).toBeUndefined();
    expect(video.videoWorkflowIdsByMode).toEqual({ I2VA: retainedWorkflow.id });
    expect(video.videoGenerationByMode).toEqual({ I2VA: apiTarget });
    const globalDefaults = fixture.db.require<{ value: Video }>(
      'preference',
      'generation-defaults',
    ).value;
    expect(globalDefaults.videoWorkflowId).toBeUndefined();
    expect(globalDefaults.videoGeneration).toBeUndefined();
    expect(globalDefaults.videoWorkflowIdsByMode).toEqual({ I2VA: retainedWorkflow.id });
    expect(globalDefaults.videoGenerationByMode).toEqual({ I2VA: apiTarget });
    expect(fixture.db.get('workflow', removedWorkflow.id)).toBeUndefined();
    expect(fixture.db.require<Project>('project', project.id).videoGeneration).toBeUndefined();
  }));
