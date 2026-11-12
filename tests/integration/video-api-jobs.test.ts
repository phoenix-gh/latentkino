import { expect, test, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, truncate, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { VideoApiJobRunner } from '../../src/features/jobs/video-api-runner';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import type { GenerationResult, Job, Mode, Provider, Segment } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function videoServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
) {
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    void handler(request, response);
  });
  await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Invalid server address');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((complete) => server.close(() => complete()));
    },
  };
}

function configureVideo(fixture: Fixture, baseUrl: string, mode: Mode = 'T2VA') {
  const settings = new SettingsService(fixture.db, fixture.root, { get: () => '', set: () => {} });
  const provider = fixture.db.put('provider', 'video-provider', {
    name: 'Video API',
    baseUrl,
    apiKey: '',
    enabled: true,
    headers: [],
    models: [
      {
        id: 'video-model',
        name: 'Video model',
        model: 'original-video',
        capabilities: ['video'],
        timeoutMs: 30000,
        videoOptions: { durationOptions: [1, 4], sizes: ['160x90'], timeoutMs: 30000 },
      },
    ],
  }).data as Provider;
  const segment = fixture.db.put(
    'segment',
    'api-segment',
    {
      videoId: fixture.video.id,
      shotId: 'shot',
      order: 0,
      title: 'First clip',
      description: '向前移动',
      prompts: { zh: '向前移动', en: 'Move forward', syncState: 'synced', submitLanguage: 'en' },
      references: [],
      generationMode: mode,
      plannedSeconds: 1,
      active: true,
    },
    0,
    fixture.video.id,
  ).data;
  const target = {
    source: 'openai' as const,
    modelRef: { providerId: provider.id, modelId: 'video-model' },
  };
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    () => {},
  );
  return { settings, provider, segment, target, jobs };
}

async function multipart(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return new Request('http://videos.test', {
    method: 'POST',
    headers: { 'Content-Type': request.headers['content-type']! },
    body: Buffer.concat(chunks),
  }).formData();
}

test.each(['480p', '720p'] as const)(
  'API video jobs submit the selected %s tier',
  async (resolution) =>
    withContinuousFixture(async (fixture) => {
      const setup = configureVideo(fixture, 'http://127.0.0.1:8188');
      const model = setup.provider.models[0];
      fixture.db.put(
        'provider',
        setup.provider.id,
        {
          ...setup.provider,
          models: [
            { ...model, videoOptions: { ...model.videoOptions, sizes: ['1280x720', '854x480'] } },
          ],
        },
        setup.provider.revision,
      );
      fixture.projects.saveVideo({ ...fixture.video, spec: { ...fixture.video.spec, resolution } });
      try {
        const [job] = setup.jobs.enqueue({
          videoId: fixture.video.id,
          segmentIds: [setup.segment.id],
          videoGeneration: setup.target,
        });
        expect(job.snapshot.videoApi?.size).toBe(resolution === '480p' ? '854x480' : '1280x720');
      } finally {
        setup.jobs.stop();
      }
    }),
);

test('unsupported API tiers do not create a queued job', async () =>
  withContinuousFixture(async (fixture) => {
    const setup = configureVideo(fixture, 'http://127.0.0.1:8188');
    fixture.projects.saveVideo({
      ...fixture.video,
      spec: { ...fixture.video.spec, resolution: '480p' },
    });
    try {
      expect(() =>
        setup.jobs.enqueue({
          videoId: fixture.video.id,
          segmentIds: [setup.segment.id],
          videoGeneration: setup.target,
        }),
      ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_RESOLUTION' }));
      expect(fixture.db.list('job')).toHaveLength(0);
    } finally {
      setup.jobs.stop();
    }
  }));

test('API video jobs freeze the model, poll and save a real video without any ComfyUI configuration', async () =>
  withContinuousFixture(async (fixture) => {
    const video = await readFile(
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
    );
    const submissions: Record<string, unknown>[] = [];
    let downloads = 0;
    const server = await videoServer(async (request, response) => {
      if (request.method === 'POST') {
        const form = await multipart(request);
        submissions.push(Object.fromEntries(form.entries()));
        response.end(JSON.stringify({ id: 'remote-video', status: 'queued', progress: 0 }));
      } else if (
        new URL(request.url!, 'http://videos.test').pathname === '/videos/remote-video/content'
      ) {
        downloads++;
        response.setHeader('Content-Type', 'video/mp4');
        response.end(video);
      } else {
        response.end(JSON.stringify({ id: 'remote-video', status: 'completed', progress: 100 }));
      }
    });
    const { jobs, provider, target, segment } = configureVideo(fixture, server.url);
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      expect(job.snapshot.workflow).toBeUndefined();
      expect(job.snapshot.serviceId).toBeUndefined();
      expect(job.snapshot.videoApi).toMatchObject({
        baseUrl: server.url,
        model: 'original-video',
        size: '160x90',
      });
      fixture.db.put(
        'provider',
        provider.id,
        { ...provider, models: [{ ...provider.models[0], model: 'changed-video' }] },
        provider.revision,
      );
      await jobs.tick();
      await vi.waitFor(() =>
        expect(fixture.db.require<Job>('job', job.id).remotePromptId).toBe('remote-video'),
      );
      await jobs.tick();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(submissions).toEqual([
        { model: 'original-video', prompt: 'Move forward', seconds: '1', size: '160x90' },
      ]);
      const results = fixture.db.list<GenerationResult>('result', job.id);
      expect(results).toHaveLength(1);
      expect(results[0].info).toMatchObject({ hasAudio: true, width: 160, height: 90 });
      expect(jobs.list().items[0]).toMatchObject({
        modelName: 'Video model',
        serviceName: 'Video API',
      });
      await jobs.tick();
      expect(submissions).toHaveLength(1);
      expect(downloads).toBe(1);
      expect(fixture.db.list('result', job.id)).toHaveLength(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('uncertain video submissions never post twice, including after process recovery', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    const server = await videoServer((request) => {
      posts++;
      request.resume();
      request.socket.destroy();
    });
    const configured = configureVideo(fixture, server.url);
    let jobs = configured.jobs;
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [configured.segment.id],
        videoGeneration: configured.target,
      });
      await jobs.tick();
      await vi.waitFor(() => expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown'));
      await jobs.tick();
      jobs.stop();
      jobs = new GenerationService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        configured.settings,
        () => {},
      );
      jobs.start();
      await jobs.tick();
      expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown');
      expect(posts).toBe(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('a known remote video resumes polling after a query failure and restart without another submission', async () =>
  withContinuousFixture(async (fixture) => {
    const video = await readFile(
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
    );
    let posts = 0;
    let queryFails = true;
    const server = await videoServer((request, response) => {
      request.resume();
      if (request.method === 'POST') {
        posts++;
        response.end(JSON.stringify({ id: 'known-video', status: 'queued' }));
      } else if (new URL(request.url!, 'http://videos.test').pathname.endsWith('/content')) {
        response.setHeader('Content-Type', 'video/mp4');
        response.end(video);
      } else if (queryFails) {
        response.statusCode = 503;
        response.end(JSON.stringify({ error: { message: 'not ready' } }));
      } else {
        response.end(JSON.stringify({ id: 'known-video', status: 'completed' }));
      }
    });
    const configured = configureVideo(fixture, server.url);
    let jobs = configured.jobs;
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [configured.segment.id],
        videoGeneration: configured.target,
      });
      await jobs.tick();
      await vi.waitFor(() =>
        expect(fixture.db.require<Job>('job', job.id).remotePromptId).toBe('known-video'),
      );
      await jobs.tick();
      await vi.waitFor(() => expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown'));
      jobs.stop();
      queryFails = false;
      jobs = new GenerationService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        configured.settings,
        () => {},
      );
      jobs.start();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(posts).toBe(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('a failed video download can be retried from its known remote id without generating again', async () =>
  withContinuousFixture(async (fixture) => {
    const video = await readFile(
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
    );
    let posts = 0;
    let downloadFails = true;
    const server = await videoServer((request, response) => {
      request.resume();
      if (request.method === 'POST') {
        posts++;
        response.end(JSON.stringify({ id: 'download-video', status: 'completed' }));
      } else if (new URL(request.url!, 'http://videos.test').pathname.endsWith('/content')) {
        response.statusCode = downloadFails ? 503 : 200;
        response.setHeader('Content-Type', downloadFails ? 'application/json' : 'video/mp4');
        response.end(downloadFails ? '{}' : video);
      } else {
        response.end(JSON.stringify({ id: 'download-video', status: 'completed' }));
      }
    });
    const { jobs, target, segment } = configureVideo(fixture, server.url);
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      await jobs.tick();
      await vi.waitFor(() =>
        expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
          status: 'failed',
          resultRecoveryNeeded: true,
        }),
      );
      downloadFails = false;
      jobs.retryImageDownload({ jobId: job.id });
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(posts).toBe(1);
      expect(fixture.db.list('result', job.id)).toHaveLength(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('changing a video provider endpoint after enqueue never sends the request with the new credentials', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    const server = await videoServer((request, response) => {
      posts++;
      request.resume();
      response.end('{}');
    });
    const { jobs, target, segment, provider } = configureVideo(fixture, server.url);
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      fixture.db.put(
        'provider',
        provider.id,
        { ...provider, baseUrl: 'https://other.invalid/v1' },
        provider.revision,
      );
      await jobs.tick();
      await vi.waitFor(() => expect(fixture.db.require<Job>('job', job.id).status).toBe('failed'));
      expect(fixture.db.require<Job>('job', job.id).error).toContain('配置已改变');
      expect(posts).toBe(0);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('unsupported API video modes fail before creating any job', async () =>
  withContinuousFixture(async (fixture) => {
    const { jobs, target, segment } = configureVideo(fixture, 'http://127.0.0.1:1', 'FL2VA');
    try {
      expect(() =>
        jobs.enqueue({
          videoId: fixture.video.id,
          segmentIds: [segment.id],
          videoGeneration: target,
        }),
      ).toThrow(expect.objectContaining({ code: 'MODE_MISMATCH' }));
      expect(fixture.db.list('job')).toHaveLength(0);
    } finally {
      jobs.stop();
    }
  }));

test('I2VA uploads the frozen first-frame version as input_reference', async () =>
  withContinuousFixture(async (fixture) => {
    const video = await readFile(
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
    );
    let uploaded: Buffer | undefined;
    const server = await videoServer(async (request, response) => {
      if (request.method === 'POST') {
        const form = await multipart(request);
        const reference = form.get('input_reference');
        if (reference && typeof reference !== 'string')
          uploaded = Buffer.from(await reference.arrayBuffer());
        response.end(JSON.stringify({ id: 'reference-video', status: 'completed' }));
      } else {
        response.setHeader('Content-Type', 'video/mp4');
        response.end(video);
      }
    });
    const { jobs, target, segment } = configureVideo(fixture, server.url, 'I2VA');
    try {
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        type: 'frame',
        name: '首帧',
      });
      const imagePath = resolve('tests/fixtures/visuals/forest.png');
      const version = await fixture.assets.addVersion(asset.id, imagePath);
      const savedSegment = fixture.db.require<Segment>('segment', segment.id);
      fixture.db.put(
        'segment',
        segment.id,
        {
          ...savedSegment,
          references: [{ assetVersionId: version.id, role: 'first_frame', slot: 0 }],
        },
        savedSegment.revision,
        fixture.video.id,
      );
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      await fixture.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/door.png'));
      await jobs.tick();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(uploaded).toEqual(await readFile(imagePath));
      expect(job.snapshot.references[0].assetVersionId).toBe(version.id);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('a successful submission response without a remote id remains unknown and is never posted again', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    const server = await videoServer((request, response) => {
      request.resume();
      posts++;
      response.end(JSON.stringify({ status: 'queued' }));
    });
    const { jobs, target, segment } = configureVideo(fixture, server.url);
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      await jobs.tick();
      await vi.waitFor(() => expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown'));
      await jobs.tick();
      expect(posts).toBe(1);
      expect(fixture.db.require<Job>('job', job.id).remotePromptId).toBeUndefined();
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('a late poll response cannot restart a video task after local follow-up has stopped', async () =>
  withContinuousFixture(async (fixture) => {
    let answerQuery: (() => void) | undefined;
    const server = await videoServer((request, response) => {
      request.resume();
      if (request.method === 'POST')
        response.end(JSON.stringify({ id: 'slow-video', status: 'queued' }));
      else
        answerQuery = () => response.end(JSON.stringify({ id: 'slow-video', status: 'completed' }));
    });
    const { jobs, target, segment, settings } = configureVideo(fixture, server.url);
    const runner = new VideoApiJobRunner(fixture.db, fixture.assets, settings, (job, patch) => {
      const current = fixture.db.require<Job>('job', job.id);
      return fixture.db.put('job', job.id, { ...current, ...patch }, current.revision).data;
    });
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      await runner.process(job);
      expect(fixture.db.require<Job>('job', job.id).remotePromptId).toBe('slow-video');
      const processing = runner.process(fixture.db.require<Job>('job', job.id));
      await vi.waitFor(() => expect(answerQuery).toBeTypeOf('function'));
      const queued = fixture.db.require<Job>('job', job.id);
      fixture.db.put('job', job.id, { ...queued, status: 'unknown' }, queued.revision);
      const stopped = jobs.stopFollowUp({ jobId: job.id });
      answerQuery!();
      await processing;
      expect(fixture.db.require<Job>('job', job.id)).toEqual(stopped);
      await jobs.tick();
      expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown');
      expect(fixture.db.list('result', job.id)).toHaveLength(0);
    } finally {
      runner.stop();
      jobs.stop();
      await server.close();
    }
  }));

test('audio returned as video is rejected without a result and remains eligible for download recovery', async () =>
  withContinuousFixture(async (fixture) => {
    const audioPath = join(fixture.root, 'audio-only.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:a',
      'pcm_s16le',
      audioPath,
    ]);
    const audio = await readFile(audioPath);
    let posts = 0;
    const server = await videoServer((request, response) => {
      request.resume();
      if (request.method === 'POST') {
        posts++;
        response.end(JSON.stringify({ id: 'audio-video', status: 'completed' }));
      } else {
        response.setHeader('Content-Type', 'video/mp4');
        response.end(audio);
      }
    });
    const { jobs, target, segment } = configureVideo(fixture, server.url);
    try {
      const [job] = jobs.enqueue({
        videoId: fixture.video.id,
        segmentIds: [segment.id],
        videoGeneration: target,
      });
      await jobs.tick();
      await vi.waitFor(() =>
        expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
          status: 'failed',
          resultRecoveryNeeded: true,
        }),
      );
      expect(fixture.db.list('result', job.id)).toHaveLength(0);
      expect(posts).toBe(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test.each(['oversize', 'missing'] as const)(
  'a locally %s first frame fails without submitting or locking the segment as unknown',
  async (failure) =>
    withContinuousFixture(async (fixture) => {
      let posts = 0;
      const server = await videoServer((request, response) => {
        request.resume();
        posts++;
        response.end(JSON.stringify({ id: 'unexpected-video', status: 'queued' }));
      });
      const { jobs, target, segment } = configureVideo(fixture, server.url, 'I2VA');
      try {
        const asset = fixture.assets.create({
          projectId: fixture.project.id,
          type: 'frame',
          name: '首帧',
        });
        const version = await fixture.assets.addVersion(
          asset.id,
          resolve('tests/fixtures/visuals/forest.png'),
        );
        const savedSegment = fixture.db.require<Segment>('segment', segment.id);
        fixture.db.put(
          'segment',
          segment.id,
          {
            ...savedSegment,
            references: [{ assetVersionId: version.id, role: 'first_frame', slot: 0 }],
          },
          savedSegment.revision,
        );
        const [job] = jobs.enqueue({
          videoId: fixture.video.id,
          segmentIds: [segment.id],
          videoGeneration: target,
        });
        const path = fixture.assets.media.resolve(version.fileId);
        if (failure === 'oversize') await truncate(path, 32_000_001);
        else await unlink(path);
        await jobs.tick();
        await vi.waitFor(() =>
          expect(fixture.db.require<Job>('job', job.id).status).toBe('failed'),
        );
        expect(fixture.db.require<Job>('job', job.id).remotePromptId).toBeUndefined();
        expect(posts).toBe(0);
        expect(fixture.db.list('result', job.id)).toHaveLength(0);
        // 本地失败已确定没有远端任务，用户应能修复素材后重新创建生成任务。
        expect(() =>
          jobs.enqueue({
            videoId: fixture.video.id,
            segmentIds: [segment.id],
            videoGeneration: target,
          }),
        ).not.toThrow();
      } finally {
        jobs.stop();
        await server.close();
      }
    }),
);
