import { expect, test } from 'vitest';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { ApiWorkflow, Mapping, VideoResolution } from '../../src/shared/domain';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';

const template: ApiWorkflow = {
  '1': { class_type: 'Text', inputs: { text: '' } },
  '9': {
    class_type: 'ResolutionSelector',
    inputs: { megapixels: 0.4, aspect_ratio: '16:9' },
  },
  '10': { class_type: 'SaveVideo', inputs: {} },
};

const resolutionMapping: Mapping = {
  source: 'resolution',
  nodeId: '9',
  input: 'megapixels',
  transform: 'resolutionMap',
  resolutionValues: [
    { resolution: '480p', value: 0.4 },
    { resolution: '720p', value: 1 },
  ],
};

async function withComfySubmission(
  run: (baseUrl: string, prompts: ApiWorkflow[]) => Promise<void>,
) {
  const prompts: ApiWorkflow[] = [];
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/prompt' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      prompts.push(JSON.parse(Buffer.concat(chunks).toString()).prompt);
      response.end(JSON.stringify({ prompt_id: randomUUID() }));
      return;
    }
    response.end('{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address() as { port: number };
    await run(`http://127.0.0.1:${address.port}`, prompts);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test.each([
  { resolution: '480p' as VideoResolution, expectedMegapixels: 0.4 },
  { resolution: '720p' as VideoResolution, expectedMegapixels: 1 },
  { resolution: undefined, expectedMegapixels: 1 },
])(
  'video submissions map the saved tier and preserve the snapshot ($resolution)',
  async ({ resolution, expectedMegapixels }) =>
    withContinuousFixture((fixture) =>
      withComfySubmission(async (baseUrl, prompts) => {
        const settings = new SettingsService(fixture.db, fixture.root, {
          get: () => '',
          set: () => {},
        });
        const service = settings.saveComfyService({
          name: '测试',
          baseUrl,
          headers: [],
          enabled: true,
        });
        const workflows = new WorkflowService(fixture.db);
        const workflow = workflows.save({
          name: '分辨率测试',
          serviceId: service.id,
          outputType: 'video',
          modes: ['T2VA'],
          template,
          mappings: [
            { source: 'prompt', nodeId: '1', input: 'text' },
            { source: 'aspectRatio', nodeId: '9', input: 'aspect_ratio' },
            resolutionMapping,
          ],
        });
        const video = fixture.projects.saveVideo({
          ...fixture.video,
          spec: { ...fixture.video.spec, resolution, aspectRatio: '9:16', width: 90, height: 160 },
        });
        const segment = fixture.projects.workspace(video.id).segments[0];
        fixture.projects.saveSegment({
          ...segment,
          generationMode: 'T2VA',
          prompts: { zh: '阳光照进森林', en: '', submitLanguage: 'zh', syncState: 'synced' },
        });
        const jobs = new GenerationService(
          fixture.db,
          fixture.projects,
          fixture.assets,
          settings,
          () => {},
        );
        try {
          const job = jobs.enqueue({
            videoId: video.id,
            segmentIds: [segment.id],
            workflowId: workflow.id,
          })[0];
          // 排队后改档位和工作流，已经创建的任务必须仍按提交时的快照执行。
          const latest = fixture.projects.workspace(video.id).video;
          fixture.db.put(
            'video',
            video.id,
            { ...latest, spec: { ...latest.spec, resolution: '4k' } },
            latest.revision,
          );
          workflows.save({
            ...workflow,
            mappings: [
              { ...resolutionMapping, resolutionValues: [{ resolution: '720p', value: 8 }] },
            ],
          });
          await jobs.tick();
          expect(prompts).toHaveLength(1);
          expect(prompts[0]['9'].inputs).toEqual({
            megapixels: expectedMegapixels,
            aspect_ratio: '9:16',
          });
          expect(job.snapshot.videoSpec.resolution).toBe(resolution);
          expect(job.snapshot.videoSpec).toMatchObject({ width: 90, height: 160 });
        } finally {
          jobs.stop();
        }
      }),
    ),
);

test('workflow save rejects incompatible resolution values and trials reject unsupported tiers before queuing', async () =>
  withContinuousFixture(async (fixture) => {
    const workflows = new WorkflowService(fixture.db);
    const input = {
      name: '分辨率测试',
      outputType: 'video' as const,
      template,
      mappings: [resolutionMapping],
    };
    expect(() =>
      workflows.save({
        ...input,
        mappings: [
          { ...resolutionMapping, resolutionValues: [{ resolution: '720p', value: '720p' }] },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_MAPPING' }));
    expect(fixture.db.list('workflow')).toHaveLength(0);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const service = settings.saveComfyService({
      name: '测试',
      baseUrl: 'http://127.0.0.1:8188',
      headers: [],
      enabled: true,
    });
    const workflow = workflows.save({ ...input, serviceId: service.id });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      expect(() =>
        jobs.trial({
          projectId: fixture.project.id,
          workflowId: workflow.id,
          parameters: { prompt: '测试', resolution: '4k' },
        }),
      ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_RESOLUTION' }));
      expect(fixture.db.list('job')).toHaveLength(0);
      const trial = jobs.trial({
        projectId: fixture.project.id,
        workflowId: workflow.id,
        parameters: { prompt: '测试', resolution: '480p' },
      });
      expect(trial.snapshot.parameters).toMatchObject({ resolution: '480p' });
    } finally {
      jobs.stop();
    }
  }));

test('video settings save the generation tier without invalidating the production plan', async () =>
  withContinuousFixture(async (fixture) => {
    const video = fixture.db.put(
      'video',
      fixture.video.id,
      {
        ...fixture.video,
        videoWorkflowId: 'legacy-workflow',
        stageStates: { brief: 'confirmed', plan: 'confirmed' },
      },
      fixture.video.revision,
    ).data;
    const saved = fixture.projects.saveGenerationSettings({
      videoId: video.id,
      expectedRevision: video.revision,
      resolution: '480p',
    });
    expect(saved.spec.resolution).toBe('480p');
    expect(saved.stageStates).toEqual({ brief: 'confirmed', plan: 'confirmed' });
    expect(saved.videoWorkflowId).toBe('legacy-workflow');
    expect(saved.spec.width).toBe(video.spec.width);
    expect(() =>
      fixture.projects.saveGenerationSettings({
        videoId: video.id,
        expectedRevision: video.revision,
        resolution: '720p',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  }));

test('video settings save resolution and aspect ratio together while preserving ratio locks', async () =>
  withContinuousFixture(async (fixture) => {
    const changed = fixture.projects.saveGenerationSettings({
      videoId: fixture.video.id,
      expectedRevision: fixture.video.revision,
      resolution: '480p',
      aspectRatio: '9:16',
    });
    expect(changed.spec).toMatchObject({
      resolution: '480p',
      aspectRatio: '9:16',
      width: 90,
      height: 160,
    });
    const project = fixture.projects.save({
      ...fixture.project,
      ratioLocked: true,
      defaultSpec: changed.spec,
    });
    const locked = fixture.projects.workspace(fixture.video.id).video;
    const saved = fixture.projects.saveGenerationSettings({
      videoId: locked.id,
      expectedRevision: locked.revision,
      resolution: '720p',
    });
    expect(saved.spec).toMatchObject({
      resolution: '720p',
      aspectRatio: project.defaultSpec.aspectRatio,
    });
    expect(() =>
      fixture.projects.saveGenerationSettings({
        videoId: saved.id,
        expectedRevision: saved.revision,
        aspectRatio: '16:9',
        resolution: '480p',
      }),
    ).toThrow(expect.objectContaining({ code: 'RATIO_LOCKED' }));
  }));
