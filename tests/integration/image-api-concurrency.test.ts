/**
 * 图片 API 并发控制：每个图片接口（提供商 + 模型）可独立配置并发上限，
 * 任务队列（GenerationService）与独立图片创作（ImageCreationService）共享槽位，
 * 不同接口互不阻塞。
 */
import { expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ImageCreationService } from '../../src/features/assets/image-service';
import { ImageApiConcurrencyTracker } from '../../src/features/jobs/image-api-concurrency';
import type { Job } from '../../src/shared/domain';
import type { ImageCreation } from '../../src/features/assets/image-types';

const TINY_PNG_BASE64 = readFileSync(resolve('tests/fixtures/visuals/forest.png')).toString(
  'base64',
);

interface PendingRequest {
  model: string;
  prompt: string;
  resolve: () => void;
}

/** 模拟 OpenAI 兼容图片生成服务：每个请求挂起直到测试手动放行，用于精确观察同时在途数量。 */
async function withGatedImageServer(
  run: (
    baseUrl: string,
    serverState: { pending: PendingRequest[]; maxConcurrentByModel: Record<string, number> },
  ) => Promise<void>,
) {
  const pending: PendingRequest[] = [];
  const activeByModel: Record<string, number> = {};
  const maxConcurrentByModel: Record<string, number> = {};
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model: string;
        prompt: string;
      };
      activeByModel[body.model] = (activeByModel[body.model] ?? 0) + 1;
      maxConcurrentByModel[body.model] = Math.max(
        maxConcurrentByModel[body.model] ?? 0,
        activeByModel[body.model],
      );
      let resolved = false;
      pending.push({
        model: body.model,
        prompt: body.prompt,
        resolve: () => {
          if (resolved) return;
          resolved = true;
          activeByModel[body.model] -= 1;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ data: [{ b64_json: TINY_PNG_BASE64 }] }));
        },
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`, {
      pending,
      maxConcurrentByModel,
    });
  } finally {
    for (const item of pending) item.resolve();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test('同一图片接口按配置的并发数并行，不同接口各自独立不互相阻塞', () =>
  withContinuousFixture((f) =>
    withGatedImageServer(async (baseUrl, state) => {
      const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
      const provider = settings.saveProvider({
        name: '多模型图片服务',
        baseUrl,
        apiKey: 'test-key',
        headers: [],
        enabled: true,
        models: [
          {
            id: 'model-fast',
            name: '高并发模型',
            model: 'fast-img',
            capabilities: ['image'],
            timeoutMs: 60000,
            imageOptions: { maxConcurrency: 2 },
          },
          {
            id: 'model-slow',
            name: '单并发模型',
            model: 'slow-img',
            capabilities: ['image'],
            timeoutMs: 60000,
            imageOptions: { maxConcurrency: 1 },
          },
        ],
      });
      const fastModel = provider.models.find((item) => item.model === 'fast-img')!;
      const slowModel = provider.models.find((item) => item.model === 'slow-img')!;
      const tracker = new ImageApiConcurrencyTracker();
      const jobs = new GenerationService(
        f.db,
        f.projects,
        f.assets,
        settings,
        () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        tracker,
      );
      try {
        const fastTarget = {
          source: 'openai' as const,
          modelRef: { providerId: provider.id, modelId: fastModel.id },
        };
        const slowTarget = {
          source: 'openai' as const,
          modelRef: { providerId: provider.id, modelId: slowModel.id },
        };
        const enqueue = (name: string, target: typeof fastTarget) => {
          const asset = f.assets.create({
            projectId: f.project.id,
            type: 'prop',
            name,
            description: name,
            prompt: name,
          });
          return jobs.generateAsset({
            assetId: asset.id,
            parameters: { prompt: name },
            imageGeneration: target,
          });
        };
        const fast1 = enqueue('fast-1', fastTarget);
        const fast2 = enqueue('fast-2', fastTarget);
        const fast3 = enqueue('fast-3', fastTarget);
        const slow1 = enqueue('slow-1', slowTarget);
        const slow2 = enqueue('slow-2', slowTarget);

        await jobs.tick();
        // fast-img 最多同时 2 个，slow-img 最多同时 1 个，两接口同时在途共 3 个。
        await vi.waitFor(() => expect(state.pending).toHaveLength(3));
        expect(state.pending.filter((item) => item.model === 'fast-img')).toHaveLength(2);
        expect(state.pending.filter((item) => item.model === 'slow-img')).toHaveLength(1);
        expect(f.db.require<Job>('job', fast3.id).status).toBe('created');
        expect(f.db.require<Job>('job', slow2.id).status).toBe('created');

        // 放行一个 fast-img 后，fast-3 补位；slow-2 仍等待 slow-1。
        state.pending.find((item) => item.model === 'fast-img')!.resolve();
        await vi.waitFor(() => expect(f.db.require<Job>('job', fast1.id).status).toBe('succeeded'));
        await jobs.tick();
        await vi.waitFor(() => expect(state.pending).toHaveLength(4));
        expect(state.pending.filter((item) => item.model === 'fast-img')).toHaveLength(3);
        expect(state.pending.filter((item) => item.model === 'slow-img')).toHaveLength(1);

        // 放行剩余全部请求。
        for (const item of state.pending.slice(1)) item.resolve();
        await vi.waitFor(() => expect(f.db.require<Job>('job', slow1.id).status).toBe('succeeded'));
        await jobs.tick();
        await vi.waitFor(() => expect(state.pending).toHaveLength(5));
        state.pending[4].resolve();
        await vi.waitFor(() => {
          expect(f.db.require<Job>('job', fast2.id).status).toBe('succeeded');
          expect(f.db.require<Job>('job', fast3.id).status).toBe('succeeded');
          expect(f.db.require<Job>('job', slow2.id).status).toBe('succeeded');
        });
        expect(state.maxConcurrentByModel['fast-img']).toBe(2);
        expect(state.maxConcurrentByModel['slow-img']).toBe(1);
      } finally {
        jobs.stop();
      }
    }),
  ));

test('独立图片创作与任务队列共享同一接口并发槽位，取消排队任务不会误发请求', () =>
  withContinuousFixture((f) =>
    withGatedImageServer(async (baseUrl, state) => {
      const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
      const provider = settings.saveProvider({
        name: '共享并发服务',
        baseUrl,
        apiKey: 'test-key',
        headers: [],
        enabled: true,
        models: [
          {
            id: 'model-shared',
            name: '双并发模型',
            model: 'shared-img',
            capabilities: ['image'],
            timeoutMs: 60000,
            imageOptions: { maxConcurrency: 2 },
          },
        ],
      });
      const model = provider.models[0];
      const tracker = new ImageApiConcurrencyTracker();
      const jobs = new GenerationService(
        f.db,
        f.projects,
        f.assets,
        settings,
        () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        tracker,
      );
      const images = new ImageCreationService(
        f.db,
        f.assets,
        settings,
        jobs,
        () => {},
        undefined,
        tracker,
      );
      try {
        const asset = f.assets.create({
          projectId: f.project.id,
          type: 'prop',
          name: '队列任务',
          description: '队列任务',
          prompt: 'job-1',
        });
        const queuedJob = jobs.generateAsset({
          assetId: asset.id,
          parameters: { prompt: 'job-1' },
          imageGeneration: {
            source: 'openai',
            modelRef: { providerId: provider.id, modelId: model.id },
          },
        });
        await jobs.tick();
        await vi.waitFor(() => expect(state.pending).toHaveLength(1));

        // 此时槽位已占 1/2：第一个独立创作立即启动（2/2），第二个和第三个排队。
        const first = images.create({
          projectId: f.project.id,
          assetType: 'prop',
          name: '独立1',
          prompt: 'create-1',
          source: 'openai',
          providerId: provider.id,
          modelId: model.id,
          model: model.model,
          size: '1024x1024',
        });
        const cancelled = images.create({
          projectId: f.project.id,
          assetType: 'prop',
          name: '独立2-取消',
          prompt: 'create-2',
          source: 'openai',
          providerId: provider.id,
          modelId: model.id,
          model: model.model,
          size: '1024x1024',
        });
        const third = images.create({
          projectId: f.project.id,
          assetType: 'prop',
          name: '独立3',
          prompt: 'create-3',
          source: 'openai',
          providerId: provider.id,
          modelId: model.id,
          model: model.model,
          size: '1024x1024',
        });
        expect(first.status).toBe('running');
        expect(cancelled.status).toBe('created');
        expect(third.status).toBe('created');
        await vi.waitFor(() => expect(state.pending).toHaveLength(2));

        // 取消排队中的第二个任务，释放第一个任务后应跳过它直接执行第三个。
        images.cancel(cancelled.id);
        expect(f.db.require<ImageCreation>('image_creation', cancelled.id).status).toBe(
          'interrupted',
        );
        state.pending[0].resolve();
        await vi.waitFor(() =>
          expect(f.db.require<Job>('job', queuedJob.id).status).toBe('succeeded'),
        );
        await vi.waitFor(() => expect(state.pending).toHaveLength(3));
        expect(state.pending[2].prompt).toContain('create-3');

        state.pending[1].resolve();
        state.pending[2].resolve();
        await vi.waitFor(() => {
          expect(f.db.require<ImageCreation>('image_creation', first.id).status).toBe('succeeded');
          expect(f.db.require<ImageCreation>('image_creation', third.id).status).toBe('succeeded');
        });
        expect(state.maxConcurrentByModel['shared-img']).toBe(2);
      } finally {
        images.dispose();
        jobs.stop();
      }
    }),
  ));

test('图片接口并发数校验拒绝超出范围或非整数的值', () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    const saveWith = (maxConcurrency: number) =>
      settings.saveProvider({
        name: '校验服务',
        baseUrl: 'http://127.0.0.1:9999',
        apiKey: 'test-key',
        headers: [],
        enabled: true,
        models: [
          {
            id: '',
            name: '图片模型',
            model: 'img-v1',
            capabilities: ['image'],
            timeoutMs: 60000,
            imageOptions: { maxConcurrency },
          },
        ],
      });
    expect(() => saveWith(0)).toThrow(
      expect.objectContaining({ code: 'INVALID_IMAGE_CONCURRENCY' }),
    );
    expect(() => saveWith(17)).toThrow(
      expect.objectContaining({ code: 'INVALID_IMAGE_CONCURRENCY' }),
    );
    expect(() => saveWith(2.5)).toThrow(
      expect.objectContaining({ code: 'INVALID_IMAGE_CONCURRENCY' }),
    );
    expect(saveWith(4).models[0].imageOptions?.maxConcurrency).toBe(4);
  }));
