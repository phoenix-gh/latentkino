import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ReferenceImageService } from '../../src/features/assets/reference-image-service';

test('uploaded references are project-scoped and retain their original media', async () =>
  withContinuousFixture(async (fixture) => {
    const service = new ReferenceImageService(fixture.db, fixture.assets.media);
    const images = await service.upload({
      projectId: fixture.project.id,
      paths: [resolve('tests/fixtures/visuals/forest.png')],
    });
    expect(images).toHaveLength(1);
    expect(service.resolve(fixture.project.id, [images[0].id])[0].file.id).toBe(images[0].fileId);
    const otherProject = fixture.projects.create({
      name: 'Other',
      defaultSpec: fixture.project.defaultSpec,
    });
    expect(() => service.resolve(otherProject.id, [images[0].id])).toThrow();
    expect(fixture.assets.list(fixture.project.id).assets).toHaveLength(0);
  }));

test('workflow trials bind uploaded references as image inputs and enforce their limit', async () =>
  withContinuousFixture(async (fixture) => {
    const { SettingsService } = await import('../../src/features/settings/service');
    const { GenerationService } = await import('../../src/features/jobs/service');
    const { WorkflowService } = await import('../../src/features/workflows/service');
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    const references = await new ReferenceImageService(fixture.db, fixture.assets.media).upload({
      projectId: fixture.project.id,
      paths: [resolve('tests/fixtures/visuals/forest.png')],
    });
    fixture.db.put('comfy_service', 'reference-service', {
      name: '本地',
      baseUrl: 'http://127.0.0.1:8188',
      headers: [],
      enabled: true,
    });
    const workflow = new WorkflowService(fixture.db).save({
      name: '参考图工作流',
      serviceId: 'reference-service',
      outputType: 'image',
      maxReferences: 1,
      template: {
        '1': { class_type: 'LoadImage', inputs: { image: '' } },
        '2': { class_type: 'SaveImage', inputs: {} },
      },
      mappings: [
        {
          source: 'firstFrame',
          nodeId: '1',
          input: 'image',
          transform: 'identity',
          required: true,
        },
      ],
      outputNodes: ['2'],
    });
    try {
      const job = jobs.trial({
        projectId: fixture.project.id,
        workflowId: workflow.id,
        parameters: { prompt: '参考图' },
        referenceImageIds: [references[0].id],
      });
      expect(job.snapshot.referenceImageIds).toEqual([references[0].id]);
      expect(() =>
        jobs.trial({
          projectId: fixture.project.id,
          workflowId: workflow.id,
          parameters: { prompt: '参考图' },
          referenceImageIds: [references[0].id, references[0].id],
        }),
      ).toThrow(expect.objectContaining({ code: 'REFERENCE_LIMIT' }));
    } finally {
      jobs.stop();
    }
  }));
