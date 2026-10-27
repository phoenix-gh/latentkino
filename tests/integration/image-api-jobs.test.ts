import { expect, test, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import type { Job, GenerationResult } from '../../src/shared/domain';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

async function imageServer(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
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

test('API frame jobs freeze their endpoint and model, preserve results and versions without ComfyUI', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: unknown[] = [];
    const server = await imageServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body));
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [
        { id: 'image', name: 'Artist', model: 'original-image', kind: 'image', timeoutMs: 30000 },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'frame',
      name: '首图',
      prompt: '原始首图提示词',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id });
      expect(job.snapshot.workflow).toBeUndefined();
      expect(job.snapshot.serviceId).toBeUndefined();
      expect(job.snapshot.imageApi).toMatchObject({ baseUrl: server.url, model: 'original-image' });
      settings.saveProvider({
        ...provider,
        models: [{ ...provider.models[0], model: 'changed-image' }],
      });
      await jobs.tick();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(requests).toEqual([
        { model: 'original-image', prompt: '原始首图提示词', n: 1, size: '1536x1024' },
      ]);
      const results = fixture.db.list<GenerationResult>('result', job.id);
      expect(results).toHaveLength(1);
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(1);
      await jobs.tick();
      expect(requests).toHaveLength(1);
      expect(fixture.db.list('result', job.id)).toHaveLength(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('API jobs with an uncertain submitted response never automatically post again', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    const server = await imageServer((request) => {
      posts++;
      request.resume();
      request.socket.destroy();
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [{ id: 'image', name: 'Artist', model: 'image', kind: 'image', timeoutMs: 30000 }],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '街道',
      prompt: '雨中的街道',
    });
    let jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id });
      await jobs.tick();
      await vi.waitFor(() => expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown'));
      await jobs.tick();
      jobs.stop();
      jobs = new GenerationService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        settings,
        () => {},
      );
      await jobs.tick();
      expect(posts).toBe(1);
      expect(fixture.db.require<Job>('job', job.id).status).toBe('unknown');
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('known API image results recover download after restart without an enabled provider or another paid request', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    let allowDownload = false;
    let serverUrl = '';
    const server = await imageServer((request, response) => {
      request.resume();
      if (request.url === '/image') {
        expect(request.headers.authorization).toBeUndefined();
        response.statusCode = allowDownload ? 200 : 503;
        response.end(allowDownload ? Buffer.from(png, 'base64') : 'retry later');
      } else {
        posts++;
        response.end(JSON.stringify({ data: [{ url: serverUrl + '/image' }] }));
      }
    });
    serverUrl = server.url;
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [{ id: 'image', name: 'Artist', model: 'image', kind: 'image', timeoutMs: 30000 }],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '街道',
      prompt: '雨中的街道',
    });
    let jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id });
      await jobs.tick();
      await vi.waitFor(() =>
        expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
          status: 'failed',
          resultRecoveryNeeded: true,
        }),
      );
      jobs.stop();
      settings.saveProvider({ ...provider, enabled: false });
      jobs = new GenerationService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        settings,
        () => {},
      );
      allowDownload = true;
      jobs.retryImageDownload({ jobId: job.id });
      await jobs.tick();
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

test('unsupported image references are rejected before a job is created', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: 'https://example.test/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'image', name: 'Artist', model: 'image', kind: 'image', timeoutMs: 30000 }],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const source = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '参考图',
    });
    const version = await fixture.assets.addVersion(
      source.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '变体',
      prompt: '雨中的街道',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    expect(() =>
      jobs.generateAsset({
        assetId: asset.id,
        references: [{ assetVersionId: version.id, role: 'scene', slot: 0 }],
      }),
    ).toThrow(expect.objectContaining({ code: 'IMAGE_REFERENCES_UNSUPPORTED' }));
    expect(fixture.db.list('job')).toHaveLength(0);
    jobs.stop();
  }));

test('API edit jobs pin ordered reference versions even when an asset receives a newer image', async () =>
  withContinuousFixture(async (fixture) => {
    const receivedFiles: Buffer[] = [];
    let requestPath: string | undefined;
    const server = await imageServer(async (request, response) => {
      requestPath = request.url;
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const multipart = new Request('http://images.test', {
        method: 'POST',
        headers: { 'Content-Type': request.headers['content-type']! },
        body: Buffer.concat(chunks),
      });
      const form = await multipart.formData();
      for (const file of form.getAll('image[]')) {
        if (typeof file === 'string') throw Error('Expected uploaded reference image');
        receivedFiles.push(Buffer.from(await file.arrayBuffer()));
      }
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [
        {
          id: 'image',
          name: 'Artist',
          model: 'image',
          kind: 'image',
          timeoutMs: 30000,
          imageOptions: { supportsReferences: true, maxReferences: 2 },
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const firstSource = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '门',
    });
    const secondSource = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '森林',
    });
    const firstPath = resolve('tests/fixtures/visuals/door.png');
    const secondPath = resolve('tests/fixtures/visuals/forest.png');
    const firstVersion = await fixture.assets.addVersion(firstSource.id, firstPath);
    const secondVersion = await fixture.assets.addVersion(secondSource.id, secondPath);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '融合图',
      prompt: '保留前两张图片的内容',
    });
    const references = [
      { assetVersionId: firstVersion.id, role: 'scene', slot: 0 },
      { assetVersionId: secondVersion.id, role: 'scene', slot: 1 },
    ];
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id, references });
      await fixture.assets.addVersion(
        firstSource.id,
        resolve('tests/fixtures/visuals/character.png'),
      );
      await jobs.tick();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(job.snapshot.references).toEqual(references);
      expect(requestPath).toBe('/images/edits');
      expect(receivedFiles).toEqual([await readFile(firstPath), await readFile(secondPath)]);
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(1);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('recovering a partial API result does not duplicate the first result or its asset version', async () =>
  withContinuousFixture(async (fixture) => {
    let posts = 0;
    let allowSecond = false;
    let firstDownloads = 0;
    let serverUrl = '';
    const server = await imageServer((request, response) => {
      request.resume();
      if (request.url === '/images/generations') {
        posts++;
        response.end(
          JSON.stringify({ data: [{ url: serverUrl + '/first' }, { url: serverUrl + '/second' }] }),
        );
      } else {
        if (request.url === '/first') firstDownloads++;
        const unavailable = request.url === '/second' && !allowSecond;
        response.statusCode = unavailable ? 503 : 200;
        response.end(unavailable ? 'retry later' : Buffer.from(png, 'base64'));
      }
    });
    serverUrl = server.url;
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [{ id: 'image', name: 'Artist', model: 'image', kind: 'image', timeoutMs: 30000 }],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '街道',
      prompt: '雨中的街道',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id });
      await jobs.tick();
      await vi.waitFor(
        () =>
          expect(fixture.db.require<Job>('job', job.id)).toMatchObject({
            status: 'failed',
            resultRecoveryNeeded: true,
          }),
        { timeout: 10000 },
      );
      const originalResult = fixture.db.list<GenerationResult>('result', job.id)[0];
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(1);
      allowSecond = true;
      jobs.retryImageDownload({ jobId: job.id });
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(posts).toBe(1);
      expect(firstDownloads).toBe(1);
      expect(fixture.db.require<GenerationResult>('result', originalResult.id)).toEqual(
        originalResult,
      );
      expect(fixture.db.list('result', job.id)).toHaveLength(2);
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(2);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));

test('uploaded reference images are frozen into API edit jobs and sent as image data', async () =>
  withContinuousFixture(async (fixture) => {
    const { ReferenceImageService } =
      await import('../../src/features/assets/reference-image-service');
    const received: Buffer[] = [];
    let requestPath = '';
    const server = await imageServer(async (request, response) => {
      requestPath = request.url ?? '';
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const form = await new Request('http://images.test', {
        method: 'POST',
        headers: { 'Content-Type': request.headers['content-type']! },
        body: Buffer.concat(chunks),
      }).formData();
      for (const file of form.getAll('image[]')) {
        if (typeof file === 'string') throw Error('Expected image file');
        received.push(Buffer.from(await file.arrayBuffer()));
      }
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Image API',
      baseUrl: server.url,
      headers: [],
      enabled: true,
      models: [
        {
          id: 'image',
          name: 'Artist',
          model: 'image',
          kind: 'image',
          timeoutMs: 30000,
          imageOptions: { supportsReferences: true, maxReferences: 2 },
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const path = resolve('tests/fixtures/visuals/forest.png');
    const [image] = await new ReferenceImageService(fixture.db, fixture.assets.media).upload({
      projectId: fixture.project.id,
      paths: [path],
    });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '测试',
      prompt: '参考森林',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    try {
      const job = jobs.generateAsset({ assetId: asset.id, referenceImageIds: [image.id] });
      expect(job.snapshot.referenceImageIds).toEqual([image.id]);
      await jobs.tick();
      await vi.waitFor(
        () => expect(fixture.db.require<Job>('job', job.id).status).toBe('succeeded'),
        { timeout: 10000 },
      );
      expect(requestPath).toBe('/images/edits');
      expect(received).toEqual([await readFile(path)]);
    } finally {
      jobs.stop();
      await server.close();
    }
  }));
