import { createServer } from 'node:http';
import { expect, test } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import {
  extractDeepLinkFromArgv,
  normalizeWebHubUrl,
  parseDeepLinkUrl,
} from '../../src/shared/deep-link';
import {
  applyWorkflowExternalDependencies,
  DEFAULT_WEB_HUB_URL,
  DEV_WEB_HUB_URL,
  fetchWebSources,
  fetchWebWorkflowBySlug,
  fetchWebWorkflows,
  importWebSources,
  resolveHubBaseUrl,
} from '../../src/features/comfy/web-hub';
import {
  cloudPlugins,
  pluginSources,
  registeredModels,
} from '../../src/features/comfy/source-catalog';
import {
  parsePortableWorkflow,
  serializePortableWorkflow,
} from '../../src/features/workflows/portable-workflow';
import type { Workflow } from '../../src/shared/domain';

test('parseDeepLinkUrl 解析 mkstudio:// 协议并校验安全源站地址', () => {
  expect(parseDeepLinkUrl('mkstudio://import-workflow?slug=h3-drama-pack')).toEqual({
    kind: 'import-workflow',
    slug: 'h3-drama-pack',
  });
  expect(
    parseDeepLinkUrl(
      'mkstudio://import-workflow?slug=h3-drama-pack&source=http%3A%2F%2Flocalhost%3A4321%2F',
    ),
  ).toEqual({
    kind: 'import-workflow',
    slug: 'h3-drama-pack',
    sourceUrl: 'http://localhost:4321',
  });
  // 非本地 HTTP 或带凭据的地址会被忽略，不污染源站配置。
  expect(
    parseDeepLinkUrl(
      'mkstudio://import-workflow?slug=safe-slug&source=http%3A%2F%2Fevil.example.com',
    ),
  ).toEqual({
    kind: 'import-workflow',
    slug: 'safe-slug',
  });
  expect(parseDeepLinkUrl('mkstudio://import-workflow?slug=../bad')).toBeNull();
  expect(normalizeWebHubUrl('https://user:pass@latentkino.com')).toBeNull();
  expect(
    extractDeepLinkFromArgv(['electron.exe', '.', 'mkstudio://import-workflow?slug=my-wf']),
  ).toEqual({
    kind: 'import-workflow',
    slug: 'my-wf',
  });
});

test('便携工作流导出/导入携带依赖模型源与插件源，并兼容官网直接下载的 JSON 包', () => {
  const workflow: Workflow = {
    id: 'wf-1',
    revision: 1,
    createdAt: '',
    updatedAt: '',
    name: 'H3 参考视频',
    outputType: 'video',
    modes: ['Reference'],
    template: {
      '1': {
        class_type: 'VAELoader',
        inputs: { vae_name: 'custom_vae.safetensors' },
      },
      '2': {
        class_type: 'SaveVideo',
        inputs: { video: ['1', 0] },
      },
    },
    mappings: [],
    outputNodes: ['2'],
    modelDependencies: [{ category: 'vae', name: 'custom_vae.safetensors' }],
    maxSeconds: 10,
    durationOptions: [5, 10],
    maxReferences: 4,
    continuation: false,
    enabled: true,
  };

  const json = serializePortableWorkflow(workflow, {
    registeredModels: [
      {
        category: 'vae',
        name: 'custom_vae.safetensors',
        url: 'https://example.test/models/custom_vae.safetensors',
      },
    ],
    pluginDependencies: ['https://github.com/kijai/ComfyUI-KJNodes.git/'],
  });
  const parsed = parsePortableWorkflow(json);
  expect(parsed?.pluginDependencies).toEqual(['https://github.com/kijai/ComfyUI-KJNodes']);
  expect(parsed?.modelSources).toEqual([
    {
      category: 'vae',
      name: 'custom_vae.safetensors',
      url: 'https://example.test/models/custom_vae.safetensors',
    },
  ]);

  // 兼容直接从官网 /api/workflows?slug=... 下载的 mk-workflow-hub-v1 响应包。
  const hubDownloaded = JSON.stringify({
    schemaVersion: 'mk-workflow-hub-v1',
    item: {
      slug: 'web-h3',
      name: '官网 H3 工作流',
      plugins: [{ repo: 'https://github.com/rgthree/rgthree-comfy' }],
      models: [
        {
          category: 'loras',
          name: 'web_turbo.safetensors',
          sourceUrl: 'https://example.test/models/web_turbo.safetensors',
        },
      ],
      workflowJson: JSON.stringify({
        '1': { class_type: 'LoraLoader', inputs: { lora_name: 'web_turbo.safetensors' } },
        '2': { class_type: 'SaveVideo', inputs: { images: ['1', 0] } },
      }),
    },
  });
  const parsedHub = parsePortableWorkflow(hubDownloaded);
  expect(parsedHub?.name).toBe('官网 H3 工作流');
  expect(parsedHub?.pluginDependencies).toEqual(['https://github.com/rgthree/rgthree-comfy']);
  expect(parsedHub?.modelSources).toEqual([
    {
      category: 'loras',
      name: 'web_turbo.safetensors',
      url: 'https://example.test/models/web_turbo.safetensors',
    },
  ]);
});

test('桌面端可从 Web 平台浏览导入插件源/模型源，导入工作流时自动补齐依赖且不覆盖已有自定义镜像', async () => {
  const db = openDatabase(':memory:');
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/sources') {
      res.end(
        JSON.stringify({
          schemaVersion: 'mk-sources-hub-v1',
          plugins: [
            {
              id: 'p1',
              repo: 'https://github.com/web-org/ComfyUI-WebNode',
              name: 'ComfyUI-WebNode',
              description: '在线维护插件',
              tags: ['视频'],
            },
          ],
          models: [
            {
              id: 'm1',
              category: 'loras',
              name: 'web_style.safetensors',
              url: 'https://example.test/web/web_style.safetensors',
              sizeLabel: '1.2 GB',
              description: '在线风格 LoRA',
            },
          ],
        }),
      );
      return;
    }
    if (req.url?.startsWith('/api/workflows')) {
      const workflowItem = {
        id: 'wf-web-1',
        slug: 'web-drama-pack',
        name: '官网漫剧工作流',
        tagline: '自动带插件与模型源',
        category: 'h3',
        vramRequirement: '24GB',
        version: '1.0.0',
        plugins: [{ repo: 'https://github.com/web-org/ComfyUI-AutoDep' }],
        models: [
          {
            category: 'loras',
            name: 'web_style.safetensors',
            sourceUrl: 'https://example.test/override-should-not-clobber.safetensors',
          },
          {
            category: 'diffusion_models',
            name: 'web_video_model.safetensors',
            sourceUrl: 'https://example.test/web/web_video_model.safetensors',
          },
        ],
        workflowJson: JSON.stringify({
          '1': {
            class_type: 'UNETLoader',
            inputs: { unet_name: 'web_video_model.safetensors' },
          },
          '2': { class_type: 'SaveVideo', inputs: { video: ['1', 0] } },
        }),
      };
      if (req.url.includes('slug=web-drama-pack')) {
        res.end(JSON.stringify({ schemaVersion: 'mk-workflow-hub-v1', item: workflowItem }));
      } else {
        res.end(JSON.stringify({ schemaVersion: 'mk-workflow-hub-v1', items: [workflowItem] }));
      }
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    expect(resolveHubBaseUrl()).toBe('https://latentkino.com');
    expect(DEFAULT_WEB_HUB_URL).toBe('https://latentkino.com');
    const prevDevManaged = process.env.MK_STUDIO_DEV_MANAGED;
    try {
      process.env.MK_STUDIO_DEV_MANAGED = '1';
      expect(resolveHubBaseUrl()).toBe(DEV_WEB_HUB_URL);
    } finally {
      if (prevDevManaged === undefined) delete process.env.MK_STUDIO_DEV_MANAGED;
      else process.env.MK_STUDIO_DEV_MANAGED = prevDevManaged;
    }

    const sources = await fetchWebSources({ baseUrl });
    expect(sources.plugins).toHaveLength(1);
    expect(sources.models).toHaveLength(1);

    const imported = importWebSources(db, {
      plugins: sources.plugins.map((item) => item.repo),
      models: sources.models.map((item) => ({
        category: item.category,
        name: item.name,
        url: item.url,
      })),
    });
    expect(imported).toEqual({ addedPlugins: 1, addedModels: 1, updatedModels: 0, skipped: 0 });
    expect(pluginSources(db)).toContain('https://github.com/web-org/ComfyUI-WebNode');
    expect(registeredModels(db)).toContainEqual({
      category: 'loras',
      name: 'web_style.safetensors',
      url: 'https://example.test/web/web_style.safetensors',
    });

    // 从在线工作流库拉取并自动应用依赖：补齐缺失插件源、云 GPU 共享清单与缺失模型源，保留用户已有模型地址。
    const list = await fetchWebWorkflows({ baseUrl });
    expect(list.items).toHaveLength(1);
    const fetched = await fetchWebWorkflowBySlug({ slug: 'web-drama-pack', baseUrl });
    const applied = applyWorkflowExternalDependencies(db, {
      plugins: fetched.draft.pluginDependencies,
      modelSources: fetched.draft.modelSources,
    });
    expect(applied).toEqual({
      addedPluginSources: 1,
      addedCloudPlugins: 1,
      addedModelSources: 1,
      skippedPlugins: [],
    });
    expect(pluginSources(db)).toContain('https://github.com/web-org/ComfyUI-AutoDep');
    expect(cloudPlugins(db)).toContainEqual({
      repo: 'https://github.com/web-org/ComfyUI-AutoDep',
      installed: true,
    });
    expect(registeredModels(db)).toContainEqual({
      category: 'diffusion_models',
      name: 'web_video_model.safetensors',
      url: 'https://example.test/web/web_video_model.safetensors',
    });
    // 既有模型源保留原地址，不被覆盖。
    expect(
      registeredModels(db).find((m) => m.category === 'loras' && m.name === 'web_style.safetensors')
        ?.url,
    ).toBe('https://example.test/web/web_style.safetensors');
  } finally {
    db.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
