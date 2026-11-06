import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { Job } from '../../src/shared/domain';
import { ImageCreationService } from '../../src/features/assets/image-service';
import type { ImageCreation } from '../../src/features/assets/image-types';
import { ContinuousService } from '../../src/features/continuous/service';
import { assertPlanEditable } from '../../src/features/continuous/planning';
import { GenerationService } from '../../src/features/jobs/service';
import { FrameService } from '../../src/features/media/frame-service';
import { SettingsService } from '../../src/features/settings/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';

const stoppedAt = '2026-10-25T03:00:00.000Z';
const originalError = '提交响应丢失，远端结果待核实。';
const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function createImageServices(fixture: Fixture, notify: (event: unknown) => void = () => {}) {
  const secrets = new Map<string, string>();
  const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
    get: (key) => secrets.get(key) ?? '',
    set: (key, value) => {
      secrets.set(key, value);
    },
  });
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    () => {},
  );
  const images = new ImageCreationService(fixture.db, fixture.assets, settings, jobs, notify);
  return { settings, jobs, images };
}

test.each(['asset', 'image_creation'] as const)(
  'stopped unknown %s jobs release asset deletion while preserving the original result',
  async (association) =>
    withContinuousFixture(async (fixture) => {
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        name: '树林',
        type: 'scene',
      });
      const job = fixture.db.put('job', 'uncertain-image', {
        projectId: fixture.project.id,
        assetId: association === 'asset' ? asset.id : undefined,
        status: 'unknown',
        error: originalError,
      }).data;
      if (association === 'image_creation') {
        fixture.db.put('image_creation', 'creation', {
          projectId: fixture.project.id,
          assetId: asset.id,
          jobId: job.id,
          status: 'created',
        });
      }
      expect(() => fixture.assets.remove({ assetId: asset.id, revision: asset.revision })).toThrow(
        expect.objectContaining({ code: 'ASSET_BUSY' }),
      );
      fixture.db.put('job', job.id, { ...job, followUpStoppedAt: stoppedAt }, job.revision);
      expect(
        fixture.assets.remove({ assetId: asset.id, revision: asset.revision }).deletedAt,
      ).toBeTruthy();
      expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
        status: 'unknown',
        error: originalError,
        followUpStoppedAt: stoppedAt,
      });
    }),
);

test('stopped unknown jobs release video deletion and continuous planning', async () =>
  withContinuousFixture(async (fixture) => {
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const job = fixture.db.put('job', 'uncertain-video', {
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      segmentId: segment.id,
      status: 'unknown',
      error: originalError,
    }).data;
    const input = { videoId: fixture.video.id, expectedRevision: fixture.video.revision };
    await expect(fixture.projects.removeVideo(input)).rejects.toThrow(
      expect.objectContaining({ code: 'VIDEO_BUSY' }),
    );
    expect(() => assertPlanEditable(fixture.projects.workspace(fixture.video.id))).toThrow(
      expect.objectContaining({ code: 'PLAN_IN_USE' }),
    );
    fixture.db.put('job', job.id, { ...job, followUpStoppedAt: stoppedAt }, job.revision);
    expect(() => assertPlanEditable(fixture.projects.workspace(fixture.video.id))).not.toThrow();
    await expect(fixture.projects.removeVideo(input)).resolves.toMatchObject({
      videoId: fixture.video.id,
    });
  }));

test('stopped unknown jobs release continuous draft removal', async () =>
  withContinuousFixture(async (fixture) => {
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const draft = fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        continuationSource: {
          kind: 'frame',
          shotId: segment.shotId,
          segmentId: 'predecessor',
          resultId: 'previous-result',
          sourceRevision: 1,
          sourceSignature: 'previous-source',
          point: { index: 0, ptsUs: 0, endUs: 40000 },
          assetVersionId: 'first-frame',
        },
      },
      segment.revision,
    ).data;
    const job = fixture.db.put('job', 'uncertain-draft', {
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      segmentId: draft.id,
      status: 'unknown',
    }).data;
    const service = new ContinuousService(
      fixture.db,
      fixture.projects,
      new FrameService(fixture.db, fixture.assets),
    );
    const input = {
      videoId: fixture.video.id,
      segmentId: draft.id,
      expectedRevision: draft.revision,
    };
    expect(() => service.discardDraft(input)).toThrow(
      expect.objectContaining({ code: 'JOB_ACTIVE' }),
    );
    fixture.db.put('job', job.id, { ...job, followUpStoppedAt: stoppedAt }, job.revision);
    service.discardDraft(input);
    expect(fixture.projects.workspace(fixture.video.id).segments).toHaveLength(0);
  }));

test('image creation projects a linked jobs stopped follow-up marker and original error', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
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
    const images = new ImageCreationService(fixture.db, fixture.assets, settings, jobs, () => {});
    try {
      fixture.db.put('job', 'stopped-image', {
        projectId: fixture.project.id,
        status: 'unknown',
        error: originalError,
        followUpStoppedAt: stoppedAt,
      });
      fixture.db.put(
        'image_creation',
        'linked-creation',
        {
          projectId: fixture.project.id,
          jobId: 'stopped-image',
          source: 'workflow',
          status: 'created',
          fileIds: [],
          saved: {},
        },
        0,
        fixture.project.id,
      );
      expect(images.list(fixture.project.id)[0]).toMatchObject({
        status: 'unknown',
        error: originalError,
        followUpStoppedAt: stoppedAt,
      });
    } finally {
      images.dispose();
      jobs.stop();
    }
  }));

test('standalone API unknown creation stops idempotently without losing files or repeating its POST', async () =>
  withContinuousFixture(async (fixture) => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests++;
      request.resume();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      // 服务已收到请求，但响应内容不完整，必须保留无法确认的真实结果。
      response.end('{"data":');
    });
    await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Invalid server address');
    const notifications: unknown[] = [];
    const context = createImageServices(fixture, (event) => notifications.push(event));
    let restored: ImageCreationService | undefined;
    try {
      const provider = context.settings.saveProvider({
        name: 'Images',
        baseUrl: `http://127.0.0.1:${address.port}`,
        apiKey: 'image-key',
        headers: [],
        models: [],
        enabled: true,
      });
      const creation = context.images.create({
        projectId: fixture.project.id,
        source: 'openai',
        providerId: provider.id,
        model: 'image-model',
        prompt: '清晨的树林',
        name: '树林',
        assetType: 'scene',
        size: '1024x1024',
      });
      await vi.waitFor(() =>
        expect(context.images.list(fixture.project.id)[0].status).toBe('unknown'),
      );
      const imagePath = join(fixture.root, 'preserved.png');
      await writeFile(imagePath, imageBytes);
      const file = await fixture.assets.media.importFile(imagePath);
      const receiptPath = join(fixture.root, 'preserved-receipt.json');
      const receiptText = JSON.stringify([{ b64_json: imageBytes.toString('base64') }]);
      await writeFile(receiptPath, receiptText);
      const receipt = fixture.db.put(
        'image_receipt',
        'receipt:' + creation.id,
        {
          path: receiptPath,
        },
        0,
        creation.id,
      ).data;
      const current = fixture.db.require<ImageCreation>('image_creation', creation.id);
      const uncertain = fixture.db.put(
        'image_creation',
        current.id,
        {
          ...current,
          fileIds: [file.id],
          recoveryAvailable: true,
        },
        current.revision,
        current.projectId,
      ).data;
      const notificationCount = notifications.length;
      const stopped = context.images.stopFollowUp({ creationId: creation.id });
      expect(stopped).toEqual({
        ...uncertain,
        revision: uncertain.revision + 1,
        updatedAt: expect.any(String),
        followUpStoppedAt: expect.any(String),
      });
      expect(context.images.stopFollowUp({ creationId: creation.id })).toEqual(stopped);
      expect(notifications.slice(notificationCount)).toEqual([
        { type: 'image.updated', entityId: creation.id },
      ]);
      expect(() => context.images.retryDownload(creation.id)).toThrow(
        expect.objectContaining({ code: 'JOB_FOLLOW_UP_STOPPED' }),
      );
      context.images.dispose();
      restored = new ImageCreationService(
        fixture.db,
        fixture.assets,
        context.settings,
        context.jobs,
        (event) => notifications.push(event),
      );
      expect(restored.list(fixture.project.id)[0]).toEqual(stopped);
      expect(fixture.db.require('image_receipt', 'receipt:' + creation.id)).toEqual(receipt);
      expect(await readFile(receiptPath, 'utf8')).toBe(receiptText);
      expect(await readFile(fixture.assets.media.resolve(file.id))).toEqual(imageBytes);
      expect(requests).toBe(1);
    } finally {
      restored?.dispose();
      context.images.dispose();
      context.jobs.stop();
      server.closeAllConnections();
      await new Promise<void>((complete) => server.close(() => complete()));
    }
  }));

test.each([
  { source: 'openai', status: 'running', jobId: undefined },
  { source: 'openai', status: 'succeeded', jobId: undefined },
  { source: 'openai', status: 'failed', jobId: undefined },
  { source: 'workflow', status: 'unknown', jobId: undefined },
  { source: 'openai', status: 'unknown', jobId: 'linked-job' },
] as const)(
  'standalone follow-up rejects $source $status creation with job $jobId',
  async (record) =>
    withContinuousFixture(async (fixture) => {
      const context = createImageServices(fixture);
      try {
        const creation = fixture.db.put(
          'image_creation',
          'unavailable',
          {
            projectId: fixture.project.id,
            ...record,
            fileIds: [],
            saved: {},
          },
          0,
          fixture.project.id,
        ).data;
        expect(() => context.images.stopFollowUp({ creationId: creation.id })).toThrow(
          expect.objectContaining({ code: 'JOB_FOLLOW_UP_UNAVAILABLE' }),
        );
        expect(fixture.db.require('image_creation', creation.id)).toEqual(creation);
      } finally {
        context.images.dispose();
        context.jobs.stop();
      }
    }),
);

test.each(['running', 'downloading', 'failed'] as const)(
  'startup and download recovery preserve a stopped standalone %s record',
  async (status) =>
    withContinuousFixture(async (fixture) => {
      const context = createImageServices(fixture);
      const creation = fixture.db.put(
        'image_creation',
        'stopped-record',
        {
          projectId: fixture.project.id,
          source: 'openai',
          status,
          error: originalError,
          followUpStoppedAt: stoppedAt,
          recoveryAvailable: true,
          fileIds: ['saved-file'],
          saved: {},
        },
        0,
        fixture.project.id,
      ).data;
      const notifications: unknown[] = [];
      const restored = new ImageCreationService(
        fixture.db,
        fixture.assets,
        context.settings,
        context.jobs,
        (event) => notifications.push(event),
      );
      try {
        expect(restored.list(fixture.project.id)[0]).toEqual(creation);
        expect(notifications).toEqual([]);
        expect(() => restored.retryDownload(creation.id)).toThrow(
          expect.objectContaining({ code: 'JOB_FOLLOW_UP_STOPPED' }),
        );
        expect(fixture.db.require('image_creation', creation.id)).toEqual(creation);
      } finally {
        restored.dispose();
        context.images.dispose();
        context.jobs.stop();
      }
    }),
);
