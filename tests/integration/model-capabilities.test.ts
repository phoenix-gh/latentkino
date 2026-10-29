import { expect, test } from 'vitest';
import { createServer } from 'node:http';
import { createRouter } from '../../src/runner/router';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { availableModelChoices } from '../../src/shared/model-selection';
import { imageModelChoices } from '../../src/shared/image-generation';
import type { ModelConfig } from '../../src/shared/domain';

test('dual capability models support both selectors and preserve independent image timeout in tasks', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '模型服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'both',
          name: '双能力',
          model: 'both',
          kind: 'image',
          capabilities: ['text', 'image'],
          timeoutMs: 30000,
          temperature: 0.7,
          maxTokens: 3000,
          imageOptions: { timeoutMs: 600000, sizes: ['1024x1024'] },
        },
        { id: 'image', name: '纯图像', model: 'image', capabilities: ['image'], timeoutMs: 30000 },
        { id: 'text', name: '纯文本', model: 'text', capabilities: ['text'], timeoutMs: 30000 },
        {
          id: 'legacy-image',
          name: '旧图像',
          model: 'legacy-image',
          kind: 'image',
          timeoutMs: 600000,
        },
        { id: 'legacy-text', name: '旧文本', model: 'legacy-text', timeoutMs: 30000 },
      ],
    });
    expect(availableModelChoices([provider]).map(({ model }) => model.id)).toEqual([
      'both',
      'text',
      'legacy-text',
    ]);
    expect(imageModelChoices(settings.list()).map(({ model }) => model.id)).toEqual([
      'both',
      'image',
      'legacy-image',
    ]);
    const modelRef = { providerId: provider.id, modelId: 'both' };
    settings.setDefaultModel(modelRef);
    expect(settings.resolveModel().model).toMatchObject({
      timeoutMs: 30000,
      temperature: 0.7,
      maxTokens: 3000,
    });
    settings.setImageGenerationDefaults({ source: 'openai', modelRef });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '测试',
      prompt: 'forest',
    });
    const jobs = new GenerationService(
      fixture.db,
      fixture.projects,
      fixture.assets,
      settings,
      () => {},
    );
    expect(jobs.generateAsset({ assetId: asset.id }).snapshot.imageApi?.timeoutMs).toBe(600000);
    for (const modelId of ['image', 'legacy-image']) {
      expect(() => settings.setDefaultModel({ providerId: provider.id, modelId })).toThrow();
      expect(() => settings.resolveModel({ providerId: provider.id, modelId })).toThrow();
    }
    expect(() =>
      settings.setImageGenerationDefaults({
        source: 'openai',
        modelRef: { providerId: provider.id, modelId: 'text' },
      }),
    ).toThrow();
  }));

test('text connection test accepts dual capability and blocks image-only models before any request', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: { model: string; temperature: number; max_tokens: number }[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body));
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing server address');
    const app = createRouter(fixture.db, fixture.root, Buffer.alloc(32, 7), () => {});
    try {
      const provider = app.routes.settings.saveProvider({
        name: '本地模型服务',
        baseUrl: `http://127.0.0.1:${address.port}`,
        headers: [],
        enabled: true,
        models: [
          {
            id: 'both',
            name: '双能力',
            model: 'both',
            kind: 'image',
            capabilities: ['text', 'image'],
            timeoutMs: 5000,
            temperature: 0.3,
            maxTokens: 100,
          },
          { id: 'image', name: '图像', model: 'image', capabilities: ['image'], timeoutMs: 5000 },
        ],
      });
      await expect(
        app.routes.settings.testModel({ providerId: provider.id, modelId: 'both' }),
      ).resolves.toEqual({ connected: true });
      await expect(
        app.routes.settings.testModel({ providerId: provider.id, modelId: 'image' }),
      ).rejects.toMatchObject({ code: 'IMAGE_MODEL_REQUIRES_GENERATION' });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ model: 'both', temperature: 0.3, max_tokens: 100 });
    } finally {
      // 未启动后台任务；数据库由外层 fixture 统一关闭，避免路由重复关闭同一连接。
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));

test('invalid or empty capability selection is rejected without replacing saved configuration', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
      models: [{ id: 'model', name: '模型', model: 'model', timeoutMs: 30000 }],
    });
    for (const capabilities of [[], ['audio'], 'image']) {
      expect(() =>
        settings.saveProvider({
          ...provider,
          models: [{ ...provider.models[0], capabilities } as ModelConfig],
        }),
      ).toThrow();
    }
    expect(settings.list().providers[0].models).toEqual(provider.models);
    expect(() =>
      settings.saveProvider({
        ...provider,
        models: [
          {
            ...provider.models[0],
            capabilities: ['text', 'image'],
            imageOptions: { timeoutMs: 1200001 },
          },
        ],
      }),
    ).toThrow();
  }));

test('video capability persists independently and incompatible video defaults are rejected', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '视频服务',
      baseUrl: 'http://127.0.0.1:1/v1',
      headers: [],
      enabled: true,
      models: [
        {
          id: 'video-model',
          name: '视频模型',
          model: 'custom-video',
          capabilities: ['video'] as any,
          timeoutMs: 30000,
          videoOptions: {
            protocol: 'openai-videos',
            modes: ['T2VA', 'I2VA'],
            durationOptions: [5, 10],
            sizes: ['1280x720'],
            timeoutMs: 90000,
          },
        } as ModelConfig,
      ],
    });
    const target = {
      source: 'openai' as const,
      modelRef: { providerId: provider.id, modelId: 'video-model' },
    };
    settings.setGenerationDefaults({ videoGeneration: target } as any);
    expect(settings.list().generationDefaults).toMatchObject({ videoGeneration: target });
    expect(settings.list().providers[0].models[0]).toMatchObject({
      capabilities: ['video'],
      timeoutMs: 30000,
      videoOptions: { timeoutMs: 90000, durationOptions: [5, 10] },
    });
    expect(availableModelChoices(settings.list().providers)).toEqual([]);
    expect(imageModelChoices(settings.list())).toEqual([]);
    expect(() =>
      settings.setGenerationDefaults({ videoGenerationByMode: { FL2VA: target } } as any),
    ).toThrow(expect.objectContaining({ code: 'MODE_MISMATCH' }));
    expect(settings.list().generationDefaults).toMatchObject({ videoGeneration: target });
    expect(() =>
      settings.saveProvider({
        ...provider,
        models: [{ ...provider.models[0], videoOptions: { modes: ['FL2VA'] } } as ModelConfig],
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VIDEO_OPTIONS' }));
  }));

test('invalid video protocol and parameters do not replace saved model configuration', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '视频服务',
      baseUrl: 'http://127.0.0.1:1/v1',
      headers: [],
      enabled: true,
      models: [
        { id: 'video', name: '视频', model: 'video', capabilities: ['video'], timeoutMs: 30000 },
      ],
    });
    for (const videoOptions of [
      { protocol: '' },
      { protocol: 'unknown' },
      { modes: [] },
      { modes: ['Reference'] },
      { sizes: ['auto'] },
      { durationOptions: [0] },
      { durationOptions: [1.5] },
      { timeoutMs: 0 },
    ]) {
      expect(() =>
        settings.saveProvider({
          ...provider,
          models: [{ ...provider.models[0], videoOptions } as ModelConfig],
        }),
      ).toThrow();
    }
    expect(settings.list().providers[0].models).toEqual(provider.models);
  }));
