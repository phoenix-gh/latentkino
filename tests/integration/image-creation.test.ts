import { test, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ImageCreationService } from '../../src/features/assets/image-service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { WorkflowService } from '../../src/features/workflows/service';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
function setup(f: any, url: string) {
  const secrets = new Map<string, string>(),
    settings = new SettingsService(f.db, f.assets.media.root, {
      get: (key) => secrets.get(key) ?? '',
      set: (key, value) => {
        secrets.set(key, value);
      },
    }),
    provider = settings.saveProvider({
      name: 'Images',
      baseUrl: url,
      apiKey: 'private-key',
      headers: [],
      models: [],
      enabled: true,
    }),
    jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {}),
    images = new ImageCreationService(f.db, f.assets, settings, jobs, () => {});
  return {
    settings,
    provider,
    jobs,
    images,
    input: {
      projectId: f.project.id,
      source: 'openai' as const,
      providerId: provider.id,
      model: 'image-model',
      prompt: '雨中的街道',
      name: '街道',
      assetType: 'scene' as const,
      size: '1024x1024',
    },
  };
}
test('image API persists candidates, saves one immutable version idempotently and never forwards auth to image download', async () =>
  withContinuousFixture(async (f) => {
    let count = 0,
      auth = '',
      downloadAuth = '',
      body: any;
    const server = createServer(async (req, res) => {
      if (req.url === '/picture') {
        downloadAuth = req.headers.authorization ?? '';
        res.end(Buffer.from(png, 'base64'));
        return;
      }
      count++;
      auth = req.headers.authorization ?? '';
      let raw = '';
      for await (const chunk of req) raw += chunk;
      body = JSON.parse(raw);
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [{ url: `http://127.0.0.1:${(server.address() as any).port}/picture` }],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const x = setup(f, `http://127.0.0.1:${(server.address() as any).port}`);
    try {
      f.projects.save({ ...f.project, style: '清透水彩，柔和色彩' });
      const record = x.images.create(x.input);
      await vi.waitFor(() => expect(x.images.list(f.project.id)[0].status).toBe('succeeded'));
      expect(count).toBe(1);
      expect(auth).toBe('Bearer private-key');
      expect(downloadAuth).toBe('');
      expect(body).toMatchObject({
        model: 'image-model',
        prompt: record.finalPrompt,
        size: '1024x1024',
        n: 1,
      });
      expect(body.prompt).toMatch(/^风格：清透水彩，柔和色彩\n\n目的：制作场景参考图/);
      expect(body.prompt).toMatch(/图片提示词：雨中的街道$/);
      expect(record.prompt).toBe('雨中的街道');
      expect(f.assets.list(f.project.id).assets).toHaveLength(0);
      const candidate = x.images.list(f.project.id)[0],
        version = x.images.save({ creationId: record.id, fileId: candidate.fileIds[0] }) as any;
      expect(
        (x.images.save({ creationId: record.id, fileId: candidate.fileIds[0] }) as any).id,
      ).toBe(version.id);
      expect(f.assets.list(f.project.id).versions).toHaveLength(1);
      expect(f.assets.list(f.project.id).assets[0].prompt).toBe('雨中的街道');
      expect(JSON.stringify(candidate)).not.toContain('private-key');
      expect(() => x.images.save({ creationId: record.id, fileId: randomUUID() })).toThrow();
    } finally {
      x.images.dispose();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
test('uncertain requests are never retried and persisted running requests become unknown after restart', async () =>
  withContinuousFixture(async (f) => {
    const x = setup(f, 'http://127.0.0.1:1');
    try {
      x.images.create(x.input);
      await vi.waitFor(() => expect(x.images.list(f.project.id)[0].status).toBe('unknown'));
      const count = x.images.list(f.project.id).length;
      f.db.put(
        'image_creation',
        randomUUID(),
        { ...x.input, status: 'running', fileIds: [], saved: {} },
        0,
        f.project.id,
      );
      const next = new ImageCreationService(f.db, f.assets, x.settings, x.jobs, () => {});
      expect(next.list(f.project.id).map((r) => r.status)).toEqual(['unknown', 'unknown']);
      expect(next.list(f.project.id)).toHaveLength(count + 1);
      next.dispose();
    } finally {
      x.images.dispose();
    }
  }));
test('retry download recovers a paid result without repeating image generation', async () =>
  withContinuousFixture(async (f) => {
    let generated = 0,
      downloads = 0;
    const server = createServer((req, res) => {
      if (req.url === '/picture') {
        downloads++;
        if (downloads === 1) {
          res.statusCode = 503;
          res.end();
        } else res.end(Buffer.from(png, 'base64'));
        return;
      }
      generated++;
      req.resume();
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [{ url: `http://127.0.0.1:${(server.address() as any).port}/picture` }],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const x = setup(f, `http://127.0.0.1:${(server.address() as any).port}`);
    try {
      const record = x.images.create(x.input);
      await vi.waitFor(() =>
        expect(x.images.list(f.project.id)[0]).toMatchObject({
          status: 'failed',
          recoveryAvailable: true,
        }),
      );
      x.images.retryDownload(record.id);
      expect(() => x.images.retryDownload(record.id)).toThrow();
      await vi.waitFor(() =>
        expect(x.images.list(f.project.id)[0]).toMatchObject({
          status: 'succeeded',
          recoveryAvailable: false,
        }),
      );
      expect(generated).toBe(1);
      expect(downloads).toBe(2);
      expect(x.images.list(f.project.id)[0].fileIds).toHaveLength(1);
    } finally {
      x.images.dispose();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
test.each([
  { size: '1024x1024', width: 1024, height: 1024, aspectRatio: '1:1' },
  { size: '1536x864', width: 1536, height: 864, aspectRatio: '16:9' },
  { size: '864x1536', width: 864, height: 1536, aspectRatio: '9:16' },
])(
  'workflow creation preserves $aspectRatio and only saves selected outputs',
  async ({ size, width, height, aspectRatio }) =>
    withContinuousFixture(async (f) => {
      const x = setup(f, 'http://127.0.0.1:1');
      try {
        const service = x.settings.saveComfyService({
            name: 'Comfy',
            baseUrl: 'http://127.0.0.1:1',
            enabled: true,
            headers: [],
          }),
          workflow = new WorkflowService(f.db).save({
            name: 'Image',
            serviceId: service.id,
            outputType: 'image',
            modes: [],
            template: { '1': { class_type: 'SaveImage', inputs: {} } },
            mappings: [],
            outputNodes: ['1'],
          });
        const record = x.images.create({
          ...x.input,
          source: 'workflow',
          workflowId: workflow.id,
          size,
        });
        const job = f.db.require<any>('job', record.jobId!);
        expect(job.snapshot.parameters).toMatchObject({
          prompt: record.finalPrompt,
          width,
          height,
          aspectRatio,
        });
        expect(job.snapshot.prompt).toBe(record.finalPrompt);
        expect(record.finalPrompt).toContain('目的：制作场景参考图');
        expect(record.prompt).toBe('雨中的街道');
        expect(job.assetId).toBeUndefined();
        const path = join(f.root, 'source.png');
        await writeFile(path, Buffer.from(png, 'base64'));
        const file = await f.assets.media.importFile(path);
        f.db.put(
          'result',
          randomUUID(),
          { fileId: file.id, jobId: job.id, projectId: f.project.id },
          0,
          job.id,
        );
        expect(x.images.list(f.project.id)[0].fileIds).toEqual([file.id]);
        x.images.save({ creationId: record.id, fileId: file.id });
        expect(f.assets.list(f.project.id).versions).toHaveLength(1);
      } finally {
        x.images.dispose();
      }
    }),
);
test('upload creates named assets and rejects corrupt images without creating empty assets', async () =>
  withContinuousFixture(async (f) => {
    const x = setup(f, 'http://127.0.0.1:1');
    try {
      const path = join(f.root, '小猫.png');
      await writeFile(path, Buffer.from(png, 'base64'));
      await x.images.upload({ projectId: f.project.id, type: 'character', paths: [path] });
      expect(f.assets.list(f.project.id).assets[0].name).toBe('小猫');
      const broken = join(f.root, 'broken.png');
      await writeFile(broken, 'not an image');
      await expect(
        x.images.upload({ projectId: f.project.id, type: 'scene', paths: [broken] }),
      ).rejects.toThrow();
      expect(f.assets.list(f.project.id).assets).toHaveLength(1);
    } finally {
      x.images.dispose();
    }
  }));

test('startup reconciles a persisted receipt when recovery flag was not committed', async () =>
  withContinuousFixture(async (f) => {
    const x = setup(f, 'http://127.0.0.1:1');
    const id = randomUUID(),
      path = join(f.root, 'receipt.json');
    await writeFile(path, JSON.stringify([{ b64_json: png }]));
    f.db.put(
      'image_creation',
      id,
      { ...x.input, status: 'running', fileIds: [], saved: {} },
      0,
      f.project.id,
    );
    f.db.put('image_receipt', 'receipt:' + id, { path }, 0, id);
    const resumed = new ImageCreationService(f.db, f.assets, x.settings, x.jobs, () => {});
    try {
      expect(resumed.list(f.project.id)[0]).toMatchObject({
        status: 'failed',
        recoveryAvailable: true,
      });
      resumed.retryDownload(id);
      await vi.waitFor(() => expect(resumed.list(f.project.id)[0].status).toBe('succeeded'));
    } finally {
      resumed.dispose();
      x.images.dispose();
    }
  }));
