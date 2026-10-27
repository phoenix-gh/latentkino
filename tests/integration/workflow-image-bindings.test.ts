import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { WorkflowService } from '../../src/features/workflows/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { ImageGenerationTarget, Job, Project } from '../../src/shared/domain';

type ImageFixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function configureWorkflows(fixture: ImageFixture) {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  const connection = settings.saveComfyService({
    name: 'ComfyUI',
    baseUrl: 'http://127.0.0.1:8188',
    headers: [],
    enabled: true,
  });
  const workflows = new WorkflowService(fixture.db);
  const selected = workflows.save({
    name: '移除的图片工作流',
    serviceId: connection.id,
    outputType: 'image',
    template: { '1': { class_type: 'SaveImage', inputs: {} } },
    mappings: [],
  });
  const other = workflows.save({ ...selected, id: undefined, name: '保留的图片工作流' });
  const provider = settings.saveProvider({
    name: '图片 API',
    baseUrl: 'https://image.example.test/v1',
    enabled: true,
    headers: [],
    models: [{ id: 'image', name: 'Image', model: 'image', kind: 'image', timeoutMs: 30000 }],
  });
  const apiTarget: ImageGenerationTarget = {
    source: 'openai',
    modelRef: { providerId: provider.id, modelId: 'image' },
    size: '1024x1024',
  };
  return { settings, workflows, selected, other, apiTarget };
}

test('workflow removal clears matching project and workstation image bindings while retaining history snapshots', async () =>
  withContinuousFixture(async (fixture) => {
    const environment = configureWorkflows(fixture);
    const selectedTarget: ImageGenerationTarget = {
      source: 'workflow',
      workflowId: environment.selected.id,
    };
    fixture.projects.save({
      ...fixture.project,
      imageWorkflowId: environment.selected.id,
      imageGeneration: selectedTarget,
    });
    environment.settings.setImageGenerationDefaults(selectedTarget);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '街道',
      prompt: '清晨的街道',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      environment.settings,
      () => {},
    );
    try {
      const history = jobs.generateAsset({ assetId: asset.id });

      const removed = environment.workflows.remove({
        workflowId: environment.selected.id,
        revision: environment.selected.revision,
      });

      const detached = fixture.db.require<Project>('project', fixture.project.id);
      expect(detached.imageWorkflowId).toBeUndefined();
      expect(detached.imageGeneration).toBeUndefined();
      expect(environment.settings.list().imageGenerationDefaults).toBeUndefined();
      expect(fixture.db.require<Job>('job', history.id)).toEqual(history);
      environment.workflows.restore({ workflowId: removed.id, revision: removed.revision });
      expect(
        fixture.db.require<Project>('project', fixture.project.id).imageGeneration,
      ).toBeUndefined();
      expect(environment.settings.list().imageGenerationDefaults).toBeUndefined();
    } finally {
      jobs.stop();
    }
  }));

test.each(['api', 'other-workflow'] as const)(
  'removing an image workflow preserves unrelated %s targets and project revisions',
  async (targetType) =>
    withContinuousFixture(async (fixture) => {
      const environment = configureWorkflows(fixture);
      const retainedTarget: ImageGenerationTarget =
        targetType === 'api'
          ? environment.apiTarget
          : { source: 'workflow', workflowId: environment.other.id };
      const legacyBound = fixture.projects.save({
        ...fixture.project,
        imageWorkflowId: environment.selected.id,
        imageGeneration: retainedTarget,
      });
      const unrelated = fixture.projects.create({ name: '另一个项目' });
      const unchanged = fixture.projects.save({
        ...unrelated,
        imageWorkflowId: environment.other.id,
        imageGeneration: retainedTarget,
      });
      environment.settings.setImageGenerationDefaults(retainedTarget);
      const preference = fixture.db.require<{ value: ImageGenerationTarget }>(
        'preference',
        'image-generation-defaults',
      );

      environment.workflows.remove({
        workflowId: environment.selected.id,
        revision: environment.selected.revision,
      });

      const detached = fixture.db.require<Project>('project', legacyBound.id);
      expect(detached.imageWorkflowId).toBeUndefined();
      expect(detached.imageGeneration).toEqual(retainedTarget);
      expect(fixture.db.require<Project>('project', unchanged.id)).toEqual(unchanged);
      expect(
        fixture.db.require<{ value: ImageGenerationTarget }>(
          'preference',
          'image-generation-defaults',
        ),
      ).toEqual(preference);
    }),
);

test('a project selected only through the new image binding is detached when that workflow is removed', async () =>
  withContinuousFixture(async (fixture) => {
    const environment = configureWorkflows(fixture);
    const project = fixture.projects.save({
      ...fixture.project,
      imageGeneration: { source: 'workflow', workflowId: environment.selected.id },
    });

    environment.workflows.remove({
      workflowId: environment.selected.id,
      revision: environment.selected.revision,
    });

    expect(fixture.db.require<Project>('project', project.id).imageGeneration).toBeUndefined();
  }));
