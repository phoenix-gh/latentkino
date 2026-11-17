import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { CloudService } from '../../src/features/cloud/service';
import { createRouter } from '../../src/runner/router';
import { isAllowedMethod } from '../../src/shared/api';
import type { Job, Workflow } from '../../src/shared/domain';
import type { ImageCreation } from '../../src/features/assets/image-types';

type TaskFixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function environment(fixture: TaskFixture, baseUrl = 'http://127.0.0.1:1') {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  const service = settings.saveComfyService({
    name: '本机 ComfyUI',
    baseUrl,
    headers: [],
    enabled: true,
  });
  const workflow = fixture.db.put('workflow', randomUUID(), {
    name: '图片工作流',
    serviceId: service.id,
    outputType: 'image',
    enabled: true,
    modes: [],
    template: { '1': { class_type: 'SaveImage', inputs: {} } },
    mappings: [],
    outputNodes: ['1'],
    maxSeconds: 1,
    durationOptions: [],
    maxReferences: 0,
    continuation: false,
  }).data as Workflow;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: workflow.id });
  const events: unknown[] = [];
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    (event) => events.push(event),
  );
  const seed = (overrides: Partial<Job> = {}) =>
    fixture.db.put(
      'job',
      randomUUID(),
      {
        projectId: fixture.project.id,
        status: 'unknown',
        snapshot: {
          workflow,
          serviceId: service.id,
          videoSpec: fixture.video.spec,
          prompt: '画面',
          prompts: { zh: '画面', en: '', submitLanguage: 'zh', syncState: 'synced' },
          description: '历史任务',
          references: [],
          plannedSeconds: 0,
          seed: 1,
        },
        correlationId: randomUUID(),
        sourceRevision: 1,
        resultIds: [],
        ...overrides,
      },
      0,
      overrides.projectId ?? fixture.project.id,
    ).data as Job;
  return { settings, service, workflow, events, jobs, seed };
}

async function comfyServer(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing server address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((complete) => server.close(() => complete()));
    },
  };
}

function seedImageCreation(fixture: TaskFixture, overrides: Partial<ImageCreation> = {}) {
  return fixture.db.put(
    'image_creation',
    randomUUID(),
    {
      projectId: fixture.project.id,
      source: 'openai',
      name: 'API 图片创作',
      assetType: 'scene',
      prompt: '不应返回完整请求',
      model: 'custom-image-model',
      size: '1024x1024',
      status: 'unknown',
      fileIds: [],
      saved: {},
      ...overrides,
    },
    0,
    overrides.projectId ?? fixture.project.id,
  ).data as ImageCreation;
}

test('stopping follow-up preserves history and unlocks another generation of the same shared asset', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Zara',
      prompt: '角色正面照',
    });
    const job = setup.seed({ assetId: asset.id, cancelRequested: true, error: '原始错误' });
    const result = fixture.db.put(
      'result',
      randomUUID(),
      { jobId: job.id, fileId: 'kept' },
      0,
      job.id,
    ).data;
    const version = fixture.db.put(
      'asset_version',
      randomUUID(),
      {
        assetId: asset.id,
        fileId: 'kept',
        sourceJobId: job.id,
      },
      0,
      asset.id,
    ).data;
    const original = fixture.db.put('job', job.id, {
      ...job,
      resultIds: [result.id],
      remotePromptId: 'known-receipt',
      resultRecoveryNeeded: true,
    }).data as Job;

    expect(() => setup.jobs.generateAsset({ assetId: asset.id })).toThrow();
    const stopped = setup.jobs.stopFollowUp({ jobId: job.id });

    expect(stopped.followUpStoppedAt).toEqual(expect.any(String));
    expect(stopped).toMatchObject({
      status: 'unknown',
      error: '原始错误',
      cancelRequested: true,
      remotePromptId: 'known-receipt',
      resultRecoveryNeeded: true,
      resultIds: [result.id],
      snapshot: original.snapshot,
    });
    expect(setup.jobs.stopFollowUp({ jobId: job.id })).toEqual(stopped);
    expect(setup.events).toEqual([
      expect.objectContaining({
        type: 'job.updated',
        entityId: job.id,
        revision: stopped.revision,
      }),
    ]);
    expect(fixture.db.require('result', result.id)).toEqual(result);
    expect(fixture.db.require('asset_version', version.id)).toEqual(version);
    expect(setup.jobs.generateAsset({ assetId: asset.id }).status).toBe('created');
    setup.jobs.stop();
  }));

test.each(['created', 'submitting', 'running', 'succeeded'] as const)(
  'follow-up cannot be stopped after the current status becomes %s',
  async (status) =>
    withContinuousFixture(async (fixture) => {
      const setup = environment(fixture);
      const job = setup.seed({ status });
      expect(() => setup.jobs.stopFollowUp({ jobId: job.id })).toThrow(
        expect.objectContaining({ code: 'JOB_FOLLOW_UP_UNAVAILABLE' }),
      );
      expect(fixture.db.require('job', job.id)).toEqual(job);
      setup.jobs.stop();
    }),
);

test('stopped follow-up releases the segment for a new video generation', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const videoWorkflow = fixture.db.put('workflow', randomUUID(), {
      ...setup.workflow,
      name: '视频工作流',
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
    }).data as Workflow;
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    fixture.projects.saveSegment({
      ...segment,
      generationMode: 'T2VA',
      plannedSeconds: 1,
      prompts: { zh: '向前移动', en: 'move forward', submitLanguage: 'en', syncState: 'synced' },
    });
    const job = setup.seed({ segmentId: segment.id, videoId: fixture.video.id });
    const enqueue = () =>
      setup.jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        workflowId: videoWorkflow.id,
      });
    expect(enqueue).toThrow(expect.objectContaining({ code: 'JOB_ACTIVE' }));
    setup.jobs.stopFollowUp({ jobId: job.id });
    expect(enqueue()).toMatchObject([{ segmentId: segment.id, status: 'created' }]);
    expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown');
    setup.jobs.stop();
  }));

test('stopped ComfyUI and API jobs remain unchanged after restart without polling or download recovery', async () =>
  withContinuousFixture(async (fixture) => {
    let requests = 0;
    const server = await comfyServer((_request, response) => {
      requests++;
      response.end('{}');
    });
    const setup = environment(fixture, server.baseUrl);
    const stoppedAt = '2026-10-25T00:00:00.000Z';
    const comfy = setup.seed({
      followUpStoppedAt: stoppedAt,
      cancelRequested: true,
      error: '保留 ComfyUI 错误',
    });
    const api = setup.seed({
      followUpStoppedAt: stoppedAt,
      error: '保留 API 错误',
      snapshot: {
        ...comfy.snapshot,
        workflow: undefined,
        serviceId: undefined,
        imageApi: {
          providerId: randomUUID(),
          providerName: '图片 API',
          baseUrl: server.baseUrl,
          model: 'image',
          modelName: 'image',
          size: '1024x1024',
          timeoutMs: 1000,
          supportsReferences: false,
          maxReferences: 0,
        },
      },
    });
    const receiptPath = join(fixture.root, 'receipt.json');
    await writeFile(receiptPath, JSON.stringify([{ b64_json: 'saved-result' }]));
    fixture.db.put(
      'image_job_receipt',
      `image-job-receipt:${api.id}`,
      { path: receiptPath },
      0,
      api.id,
    );
    try {
      setup.jobs.start();
      await setup.jobs.tick();
      expect(fixture.db.require('job', comfy.id)).toEqual(comfy);
      expect(fixture.db.require('job', api.id)).toEqual(api);
      expect(() => setup.jobs.retryImageDownload({ jobId: api.id })).toThrow(
        expect.objectContaining({ code: 'JOB_FOLLOW_UP_STOPPED' }),
      );
      expect(requests).toBe(0);
    } finally {
      setup.jobs.stop();
      await server.close();
    }
  }));

test('a late accepted receipt is retained without restarting a stopped task or querying its result', async () =>
  withContinuousFixture(async (fixture) => {
    let heldResponse: ServerResponse | undefined;
    const requests: string[] = [];
    const server = await comfyServer((request, response) => {
      requests.push(request.url ?? '');
      if (request.url === '/queue') heldResponse = response;
      else response.end('{}');
    });
    const setup = environment(fixture, server.baseUrl);
    const job = setup.seed({ error: '原始错误' });
    const processing = setup.jobs.tick();
    try {
      await vi.waitFor(() => expect(heldResponse).toBeDefined());
      const stopped = setup.jobs.stopFollowUp({ jobId: job.id });
      heldResponse!.end(
        JSON.stringify({
          queue_running: [[1, 'accepted', {}, { mk_studio_job: job.correlationId }]],
          queue_pending: [],
        }),
      );
      await processing;
      await setup.jobs.tick();

      expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
        status: 'unknown',
        followUpStoppedAt: stopped.followUpStoppedAt,
        error: '原始错误',
        remotePromptId: 'accepted',
      });
      expect(requests).toEqual(['/queue']);
    } finally {
      setup.jobs.stop();
      await server.close();
      await processing;
    }
  }));

test('a completed query arriving after follow-up stops does not download or import results', async () =>
  withContinuousFixture(async (fixture) => {
    let heldResponse: ServerResponse | undefined;
    const requests: string[] = [];
    const server = await comfyServer((request, response) => {
      requests.push(request.url ?? '');
      if (request.url === '/history/known') heldResponse = response;
      else response.end('{}');
    });
    const setup = environment(fixture, server.baseUrl);
    const job = setup.seed({ remotePromptId: 'known', error: '保留错误' });
    const processing = setup.jobs.tick();
    try {
      await vi.waitFor(() => expect(heldResponse).toBeDefined());
      const stopped = setup.jobs.stopFollowUp({ jobId: job.id });
      heldResponse!.end(
        JSON.stringify({
          known: {
            status: { completed: true },
            outputs: { '1': { images: [{ filename: 'late.png', type: 'output', subfolder: '' }] } },
          },
        }),
      );
      await processing;
      await setup.jobs.tick();

      expect(fixture.db.require<Job>('job', job.id)).toEqual(stopped);
      expect(fixture.db.list('result', job.id)).toEqual([]);
      expect(requests).toEqual(['/history/known']);
    } finally {
      setup.jobs.stop();
      await server.close();
      await processing;
    }
  }));

test('a late connection error cannot overwrite a stopped task', async () =>
  withContinuousFixture(async (fixture) => {
    let heldResponse: ServerResponse | undefined;
    const server = await comfyServer((_request, response) => {
      heldResponse = response;
    });
    const setup = environment(fixture, server.baseUrl);
    const job = setup.seed({ remotePromptId: 'known', error: '原始错误' });
    const processing = setup.jobs.tick();
    try {
      await vi.waitFor(() => expect(heldResponse).toBeDefined());
      const stopped = setup.jobs.stopFollowUp({ jobId: job.id });
      heldResponse!.destroy();
      await processing;
      expect(fixture.db.require<Job>('job', job.id)).toEqual(stopped);
    } finally {
      setup.jobs.stop();
      await server.close();
      await processing;
    }
  }));

test('task listing spans projects, resolves names, filters locally active jobs and validates router input', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const otherProject = fixture.projects.create({ name: '另一个项目' });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Zara',
      prompt: '角色',
    });
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      const assetJob = setup.seed({ assetId: asset.id });
      vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
      const segmentJob = setup.seed({ segmentId: segment.id, videoId: fixture.video.id });
      vi.setSystemTime(new Date('2027-01-03T00:00:00Z'));
      const videoJob = setup.seed({ videoId: fixture.video.id, status: 'succeeded' });
      vi.setSystemTime(new Date('2027-01-04T00:00:00Z'));
      const otherJob = setup.seed({
        projectId: otherProject.id,
        assetId: randomUUID(),
        followUpStoppedAt: '2027-01-04T01:00:00Z',
      });
      const app = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 7), () => {});
      const listing = app.routes.jobs.list();

      expect(listing.total).toBe(4);
      expect(listing.items.map((job) => job.id)).toEqual([
        otherJob.id,
        videoJob.id,
        segmentJob.id,
        assetJob.id,
      ]);
      expect(listing.items[0]).toMatchObject({
        projectName: '另一个项目',
        targetName: '图片工作流',
      });
      expect(listing.items[1]).toMatchObject({ targetName: 'C', videoName: 'C' });
      expect(listing.items[2].targetName).toBe(segment.title);
      expect(listing.items[3].targetName).toBe('Zara');
      expect(app.routes.jobs.list({ scope: 'active' }).items.map((job) => job.id)).toEqual([
        segmentJob.id,
        assetJob.id,
      ]);
      expect(app.routes.jobs.list({ offset: 1, limit: 1 })).toMatchObject({
        total: 4,
        items: [{ id: videoJob.id }],
      });
      expect(() => app.routes.jobs.list({ offset: -1 })).toThrow();
      expect(() => app.routes.jobs.list({ limit: 0 })).toThrow();
      expect(() => app.routes.jobs.stopFollowUp({ jobId: 'invalid-id' })).toThrow();
      expect(isAllowedMethod('jobs.list')).toBe(true);
      expect(isAllowedMethod('jobs.stopFollowUp')).toBe(true);
    } finally {
      vi.useRealTimers();
      setup.jobs.stop();
    }
  }));

test('任务摘要标明是图片还是视频任务，任务列表按此显示图标', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const imageJob = setup.seed();
    const videoJob = fixture.db.put('job', randomUUID(), {
      projectId: fixture.project.id,
      status: 'succeeded',
      snapshot: { videoApi: { modelName: '视频模型' } },
      resultIds: [],
    }).data;
    const creation = seedImageCreation(fixture);
    const types = Object.fromEntries(
      setup.jobs.list().items.map((task) => [task.id, task.mediaType]),
    );
    expect(types[imageJob.id]).toBe('image');
    expect(types[videoJob.id]).toBe('video');
    expect(types[creation.id]).toBe('image');
    setup.jobs.stop();
  }));

test('task listing defaults to fifty records and caps requested pages at one hundred', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    for (let index = 0; index < 105; index++) setup.seed();
    expect(setup.jobs.list()).toMatchObject({ total: 105 });
    expect(setup.jobs.list().items).toHaveLength(50);
    expect(setup.jobs.list({ limit: 1000 }).items).toHaveLength(100);
    setup.jobs.stop();
  }));

test('task pages avoid full request reads and resolve related names only for the selected page', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      const oldJob = setup.seed({ status: 'succeeded' });
      for (let index = 0; index < 60; index += 1) setup.seed({ status: 'succeeded' });
      vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
      fixture.db.put('job', 'latest-a', {
        ...oldJob,
        createdAt: undefined,
        status: 'unknown',
        followUpStoppedAt: '2027-01-02T01:00:00Z',
      });
      fixture.db.put('job', 'latest-z', {
        ...oldJob,
        createdAt: undefined,
        status: 'running',
      });
      const originalList = fixture.db.list;
      const fullReads = vi.spyOn(fixture.db, 'list').mockImplementation((kind, parentId) => {
        if (kind === 'job' || kind === 'image_creation')
          throw new Error('任务摘要不应读取完整生成请求');
        return originalList(kind, parentId);
      });
      const relatedReads = vi.spyOn(fixture.db, 'get');

      expect(setup.jobs.list({ offset: 1, limit: 1 })).toMatchObject({
        total: 63,
        items: [{ id: 'latest-a', projectName: 'P', targetName: '图片工作流' }],
      });
      expect(relatedReads.mock.calls).toEqual([['project', fixture.project.id]]);
      relatedReads.mockClear();
      expect(setup.jobs.list({ limit: 2 }).items.map((task) => task.id)).toEqual([
        'latest-z',
        'latest-a',
      ]);
      expect(relatedReads.mock.calls).toEqual([['project', fixture.project.id]]);
      relatedReads.mockClear();
      expect(setup.jobs.list({ scope: 'active', limit: 1 })).toMatchObject({
        total: 1,
        items: [{ id: 'latest-z', status: 'running' }],
      });
      expect(relatedReads.mock.calls).toEqual([['project', fixture.project.id]]);
      fullReads.mockRestore();
      relatedReads.mockRestore();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      setup.jobs.stop();
    }
  }));

test('projected task summaries preserve tool priority and API, audio and missing-metadata fallbacks', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const snapshots = {
      tool: { tool: { kind: 'h3-image' }, description: '工具任务说明' },
      video: { videoApi: { modelName: '', model: 'video-model', providerName: '' } },
      image: { imageApi: { modelName: '', model: 'image-model', providerName: '' } },
      audio: { workflow: { name: '音频工作流', outputType: 'audio' }, description: '声音段落' },
      missing: {},
    };
    for (const [id, snapshot] of Object.entries(snapshots)) {
      fixture.db.put('job', id, {
        projectId: id === 'missing' ? 'deleted-project' : fixture.project.id,
        status: 'succeeded',
        snapshot,
      });
    }
    const summaries = Object.fromEntries(setup.jobs.list().items.map((task) => [task.id, task]));

    expect(summaries.tool).toMatchObject({
      projectName: '工具箱',
      targetName: '工具任务说明',
      mediaType: 'image',
    });
    expect(summaries.video).toMatchObject({
      mediaType: 'video',
      modelName: 'video-model',
      serviceName: '视频 API',
    });
    expect(summaries.image).toMatchObject({
      mediaType: 'image',
      modelName: 'image-model',
      serviceName: '图片 API',
    });
    expect(summaries.audio).toMatchObject({
      mediaType: 'audio',
      targetName: '音频工作流',
      modelName: '音频工作流',
      serviceName: 'ComfyUI',
    });
    expect(summaries.missing).toMatchObject({
      projectName: '已删除项目',
      targetName: '生成任务',
      modelName: '生成任务',
      serviceName: 'ComfyUI',
    });
    setup.jobs.stop();
  }));

test('global task summaries merge image creations before filtering and paging without duplicating linked jobs', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const provider = setup.settings.saveProvider({
      name: '当前图片提供商',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'must-not-be-exposed',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'artist',
          name: '当前图片模型',
          model: 'configured-image',
          kind: 'image',
          timeoutMs: 1000,
        },
      ],
    });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
      const workflowJob = setup.seed();
      vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
      const apiCreation = seedImageCreation(fixture, {
        providerId: provider.id,
        modelId: 'artist',
      });
      vi.setSystemTime(new Date('2027-01-03T00:00:00Z'));
      const stoppedCreation = seedImageCreation(fixture, {
        followUpStoppedAt: '2027-01-03T01:00:00Z',
      });
      vi.setSystemTime(new Date('2027-01-04T00:00:00Z'));
      const apiJob = setup.seed({
        status: 'succeeded',
        snapshot: {
          ...workflowJob.snapshot,
          workflow: undefined,
          serviceId: undefined,
          execution: {
            provider: 'openai',
            serviceName: '任务原始提供商',
            baseUrl: 'http://127.0.0.1:2',
          },
          imageApi: {
            providerId: provider.id,
            providerName: '任务原始提供商',
            baseUrl: 'http://127.0.0.1:2',
            model: 'frozen-model',
            modelName: '任务原始模型',
            size: '1024x1024',
            timeoutMs: 1000,
            supportsReferences: false,
            maxReferences: 0,
          },
        },
      });
      vi.setSystemTime(new Date('2027-01-05T00:00:00Z'));
      seedImageCreation(fixture, {
        source: 'workflow',
        name: 'ComfyUI 创作名称',
        jobId: workflowJob.id,
        workflowId: setup.workflow.id,
      });
      seedImageCreation(fixture, {
        source: 'openai',
        name: '已关联 API 创作',
        jobId: apiJob.id,
        providerId: provider.id,
      });

      const all = setup.jobs.list();
      expect(all.total).toBe(4);
      expect(all.items.map((task) => task.id)).toEqual([
        apiJob.id,
        stoppedCreation.id,
        apiCreation.id,
        workflowJob.id,
      ]);
      expect(all.items[0]).toMatchObject({
        source: 'job',
        modelName: '任务原始模型',
        serviceName: '任务原始提供商',
      });
      expect(all.items[2]).toMatchObject({
        source: 'image-creation',
        targetName: 'API 图片创作',
        modelName: '当前图片模型',
        serviceName: '当前图片提供商',
      });
      expect(all.items[3]).toMatchObject({
        source: 'job',
        targetName: 'ComfyUI 创作名称',
        modelName: '图片工作流',
      });
      expect(
        all.items.every(
          (task) =>
            !Object.hasOwn(task, 'snapshot') &&
            !Object.hasOwn(task, 'prompt') &&
            !Object.hasOwn(task, 'apiKey'),
        ),
      ).toBe(true);
      expect(setup.jobs.list({ offset: 1, limit: 2 }).items.map((task) => task.id)).toEqual([
        stoppedCreation.id,
        apiCreation.id,
      ]);
      expect(setup.jobs.list({ scope: 'active', offset: 1, limit: 1 })).toMatchObject({
        total: 2,
        items: [{ id: workflowJob.id }],
      });
    } finally {
      vi.useRealTimers();
      setup.jobs.stop();
    }
  }));

test('standalone image task summaries retain readable names when provider and model records are unavailable', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const creation = seedImageCreation(fixture, {
      providerId: randomUUID(),
      modelId: 'removed-model',
      model: 'historical-image-model',
    });
    expect(setup.jobs.list()).toMatchObject({
      total: 1,
      items: [
        {
          id: creation.id,
          source: 'image-creation',
          projectName: 'P',
          targetName: 'API 图片创作',
          modelName: 'historical-image-model',
          serviceName: '图片 API',
        },
      ],
    });
    setup.jobs.stop();
  }));

test('the task stop route dispatches standalone image creations while keeping omitted source compatible with jobs', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = environment(fixture);
    const creation = seedImageCreation(fixture, { error: '图片原始错误' });
    const job = setup.seed({ error: '任务原始错误' });
    const app = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 7), () => {});
    const stoppedCreation = app.routes.jobs.stopFollowUp({
      jobId: creation.id,
      source: 'image-creation',
    });
    expect(fixture.db.require<ImageCreation>('image_creation', creation.id)).toMatchObject({
      followUpStoppedAt: expect.any(String),
      status: 'unknown',
      error: '图片原始错误',
    });
    expect(stoppedCreation.id).toBe(creation.id);
    expect(fixture.db.require<Job>('job', job.id).followUpStoppedAt).toBeUndefined();
    const stoppedJob = app.routes.jobs.stopFollowUp({ jobId: job.id });
    expect(stoppedJob).toMatchObject({
      followUpStoppedAt: expect.any(String),
      status: 'unknown',
      error: '任务原始错误',
    });
    expect(() =>
      app.routes.jobs.stopFollowUp({ jobId: 'invalid', source: 'image-creation' }),
    ).toThrow();
    expect(() =>
      app.routes.jobs.stopFollowUp({ jobId: job.id, source: 'invalid-source' as 'job' }),
    ).toThrow();
    setup.jobs.stop();
  }));

test('stopping local follow-up cannot bypass cloud shutdown checks for an unconfirmed submission', async () =>
  withContinuousFixture(async (fixture) => {
    const server = await comfyServer((_request, response) => response.end('{}'));
    const setup = environment(fixture, server.baseUrl);
    const account = fixture.db.put('cloud_account', randomUUID(), {
      provider: 'xiangong',
      name: '云账户',
      hasToken: false,
    }).data;
    fixture.db.put('comfy_service', setup.service.id, {
      ...setup.service,
      cloud: {
        provider: 'xiangong',
        accountId: account.id,
        instanceId: 'instance',
        autoShutdown: true,
      },
    });
    const cloud = new CloudService(
      fixture.db,
      setup.settings,
      { get: () => '', set: () => {} },
      () => {},
    );
    cloud.setTaskPauser((serviceIds) => setup.jobs.pauseForShutdown(serviceIds));
    const job = setup.seed();
    try {
      const stopped = setup.jobs.stopFollowUp({ jobId: job.id });
      await expect(cloud.shutdown(setup.service.id)).rejects.toMatchObject({ code: 'CLOUD_BUSY' });
      await expect(cloud.shutdown(setup.service.id, true, true)).rejects.toMatchObject({
        code: 'CLOUD_SUBMISSION_UNKNOWN',
      });
      expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
        status: 'unknown',
        cancelRequested: true,
        followUpStoppedAt: stopped.followUpStoppedAt,
      });
    } finally {
      setup.jobs.stop();
      cloud.dispose();
      await server.close();
    }
  }));
