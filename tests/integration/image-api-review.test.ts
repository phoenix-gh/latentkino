import { expect, test, vi } from 'vitest';
import { createServer, type RequestListener } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ImageApiJobRunner } from '../../src/features/jobs/image-api-runner';
import type { Job } from '../../src/shared/domain';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

type ImageFixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function configureImageJobs(fixture: ImageFixture, baseUrl: string) {
  const secrets = new Map<string, string>();
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: (key) => secrets.get(key) ?? '',
    set: (key, value) => {
      secrets.set(key, value);
    },
  });
  const provider = settings.saveProvider({
    name: 'Image API',
    baseUrl,
    apiKey: 'original-private-key',
    headers: [],
    enabled: true,
    models: [{ id: 'image', name: 'Artist', model: 'image', kind: 'image', timeoutMs: 30000 }],
  });
  settings.setImageGenerationDefaults({
    source: 'openai',
    modelRef: { providerId: provider.id, modelId: 'image' },
  });
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    () => {},
  );
  function createJob(name: string) {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name,
      prompt: '清晨的街道',
    });
    return jobs.generateAsset({ assetId: asset.id });
  }
  return { settings, provider, jobs, createJob };
}

async function withImageServer(handler: RequestListener, run: (baseUrl: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Invalid image server address');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((complete) => server.close(() => complete()));
  }
}

test('an unresolved API request does not block a new asset job using the same provider', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    await withImageServer(
      (request, response) => {
        posts++;
        request.resume();
        response.end(JSON.stringify({ data: [{ b64_json: png }] }));
      },
      async (baseUrl) => {
        const environment = configureImageJobs(fixture, baseUrl);
        try {
          const unresolved = environment.createJob('未确认的旧任务');
          fixture.db.put(
            'job',
            unresolved.id,
            { ...unresolved, status: 'unknown' },
            unresolved.revision,
          );
          const next = environment.createJob('下一张图片');

          await environment.jobs.tick();

          expect(fixture.db.require<Job>('job', next.id).status).not.toBe('created');
          await vi.waitFor(
            () => expect(fixture.db.require<Job>('job', next.id).status).toBe('succeeded'),
            { timeout: 10000 },
          );
          expect(fixture.db.require<Job>('job', unresolved.id).status).toBe('unknown');
          expect(posts).toBe(1);
        } finally {
          environment.jobs.stop();
        }
      },
    );
  }));

test('an unresolved API request does not block recovery of an existing paid result', async () =>
  withContinuousFixture(async (fixture) => {
    const environment = configureImageJobs(fixture, 'http://127.0.0.1:1');
    try {
      const unresolved = environment.createJob('未确认的旧任务');
      fixture.db.put(
        'job',
        unresolved.id,
        { ...unresolved, status: 'unknown' },
        unresolved.revision,
      );
      const recoverable = environment.createJob('已付费待恢复任务');
      await mkdir(fixture.assets.media.root, { recursive: true });
      const receiptPath = join(fixture.assets.media.root, 'paid-result.json');
      await writeFile(receiptPath, JSON.stringify([{ b64_json: png }]));
      fixture.db.put(
        'image_job_receipt',
        `image-job-receipt:${recoverable.id}`,
        { path: receiptPath },
        0,
        recoverable.id,
      );
      fixture.db.put(
        'job',
        recoverable.id,
        { ...recoverable, status: 'downloading' },
        recoverable.revision,
      );

      await environment.jobs.tick();

      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', recoverable.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(fixture.db.list('result', recoverable.id)).toHaveLength(1);
    } finally {
      environment.jobs.stop();
    }
  }));

test('queued jobs never send replacement provider credentials to the previous endpoint', async () =>
  withContinuousFixture(async (fixture) => {
    const receivedKeys: (string | undefined)[] = [];
    await withImageServer(
      (request, response) => {
        receivedKeys.push(request.headers.authorization);
        request.resume();
        response.end(JSON.stringify({ data: [{ b64_json: png }] }));
      },
      async (baseUrl) => {
        const environment = configureImageJobs(fixture, baseUrl);
        try {
          const queued = environment.createJob('排队中的图片');
          environment.settings.saveProvider({
            ...environment.provider,
            baseUrl: 'http://127.0.0.1:1',
            apiKey: 'replacement-private-key',
          });

          await environment.jobs.tick();

          await vi.waitFor(() =>
            expect(['succeeded', 'failed', 'unknown']).toContain(
              fixture.db.require<Job>('job', queued.id).status,
            ),
          );
          expect(fixture.db.require<Job>('job', queued.id)).toMatchObject({
            status: 'failed',
            resultRecoveryNeeded: false,
          });
          expect(fixture.db.require<Job>('job', queued.id).error).toContain('配置已改变');
          expect(receivedKeys).toEqual([]);
        } finally {
          environment.jobs.stop();
        }
      },
    );
  }));

test('unexpected API task failures are diagnosed without secrets and release the provider lock', async () =>
  withContinuousFixture(async (fixture) => {
    const processing = vi
      .spyOn(ImageApiJobRunner.prototype, 'process')
      .mockRejectedValueOnce(Error('sensitive-network-information'))
      .mockResolvedValue(undefined);
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const environment = configureImageJobs(fixture, 'http://127.0.0.1:1');
    try {
      const job = environment.createJob('诊断任务');

      await environment.jobs.tick();

      await vi.waitFor(() =>
        expect(diagnostic).toHaveBeenCalledWith(
          '[图片生成] 后台任务处理异常，请查看任务记录。',
          job.id,
        ),
      );
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('sensitive-network-information');
      expect(fixture.db.require<Job>('job', job.id).status).toBe('created');
      await environment.jobs.tick();
      expect(processing).toHaveBeenCalledTimes(2);
    } finally {
      environment.jobs.stop();
      processing.mockRestore();
      diagnostic.mockRestore();
    }
  }));
