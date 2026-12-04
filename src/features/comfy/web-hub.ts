/** 连接 Web 平台，拉取在线插件源、模型源与工作流目录并导入本地配置。 */
import { z } from 'zod';
import {
  dependencyKey,
  modelCatalog,
  modelCategories,
  modelName,
  modelSchema,
  pluginRepoSchema,
  type CatalogModel,
} from '../../shared/colab-library';
import { normalizeWebHubUrl } from '../../shared/deep-link';
import { assert, StudioError } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import {
  parseWebHubWorkflowRecord,
  type PortableWorkflowDraft,
} from '../workflows/portable-workflow';
import {
  changeSource,
  cloudPlugins,
  pluginSources,
  registerModel,
  registeredModels,
  setCloudPlugin,
} from './source-catalog';

export const DEFAULT_WEB_HUB_URL = 'https://latentkino.com';
export const DEV_WEB_HUB_URL = 'http://localhost:4321';

const webPluginSourceSchema = z.object({
  id: z.string().optional(),
  repo: pluginRepoSchema,
  name: z.string().trim().optional(),
  description: z.string().optional().default(''),
  tags: z.array(z.string()).optional().default([]),
  updatedAt: z.string().optional().default(''),
});

const webModelSourceSchema = z.object({
  id: z.string().optional(),
  category: z.enum(modelCategories),
  name: modelName,
  url: modelSchema.shape.url,
  sizeLabel: z.string().optional().default(''),
  description: z.string().optional().default(''),
  tags: z.array(z.string()).optional().default([]),
  updatedAt: z.string().optional().default(''),
});

const webWorkflowItemSchema = z.object({
  id: z.string().optional().default(''),
  slug: z.string().min(1),
  name: z.string().min(1),
  tagline: z.string().optional().default(''),
  category: z.string().optional().default('comfyui'),
  computeType: z.string().optional().default('comfyui'),
  accessTier: z.string().optional().default('free'),
  vramRequirement: z.string().optional().default(''),
  tags: z.array(z.string()).optional().default([]),
  models: z
    .array(
      z.object({
        name: z.string(),
        category: z.string(),
        sourceUrl: z.string().optional(),
        sizeLabel: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  plugins: z
    .array(
      z.object({
        repo: z.string(),
        name: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  workflowJson: z.string().optional().default('{}'),
  version: z.string().optional().default('1.0.0'),
  updatedAt: z.string().optional().default(''),
});

export type WebPluginSource = z.infer<typeof webPluginSourceSchema>;
export type WebModelSource = z.infer<typeof webModelSourceSchema>;
export type WebWorkflowItem = z.infer<typeof webWorkflowItemSchema>;

export interface WebSourcesImportResult {
  addedPlugins: number;
  addedModels: number;
  updatedModels: number;
  skipped: number;
}

export interface WorkflowDependencyApplyResult {
  addedPluginSources: number;
  addedCloudPlugins: number;
  addedModelSources: number;
  skippedPlugins: string[];
}

export function resolveHubBaseUrl(baseUrlOverride?: string): string {
  if (baseUrlOverride?.trim()) {
    const normalized = normalizeWebHubUrl(baseUrlOverride);
    assert(normalized, 'WEB_HUB_URL_INVALID', '在线库地址无效。');
    return normalized;
  }
  const envUrl = process.env.MK_STUDIO_WEB_HUB_URL?.trim();
  if (envUrl) {
    const normalized = normalizeWebHubUrl(envUrl);
    if (normalized) return normalized;
  }
  if (process.env.MK_STUDIO_DEV_MANAGED === '1') {
    return DEV_WEB_HUB_URL;
  }
  return DEFAULT_WEB_HUB_URL;
}

async function fetchHubJson(
  url: string,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new StudioError('WEB_HUB_UNREACHABLE', '无法连接在线库，请检查网络后重试。');
  }
  assert(response.ok, 'WEB_HUB_HTTP_ERROR', `在线库返回 HTTP ${response.status}，请稍后重试。`);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new StudioError('WEB_HUB_INVALID_RESPONSE', '在线库未返回有效的 JSON 数据。');
  }
  assert(
    data && typeof data === 'object' && !Array.isArray(data),
    'WEB_HUB_INVALID_RESPONSE',
    '在线库返回格式无法识别。',
  );
  return data as Record<string, unknown>;
}

/** 拉取在线平台维护的插件源与模型源列表。 */
export async function fetchWebSources(options: { baseUrl?: string; fetchFn?: typeof fetch } = {}) {
  const baseUrl = resolveHubBaseUrl(options.baseUrl);
  const raw = await fetchHubJson(`${baseUrl}/api/sources`, options.fetchFn);
  const plugins: WebPluginSource[] = Array.isArray(raw.plugins)
    ? raw.plugins
        .map((item) => webPluginSourceSchema.safeParse(item))
        .filter((result) => result.success)
        .map((result) => result.data)
    : [];
  const models: WebModelSource[] = Array.isArray(raw.models)
    ? raw.models
        .map((item) => webModelSourceSchema.safeParse(item))
        .filter((result) => result.success)
        .map((result) => result.data)
    : [];
  return { baseUrl, plugins, models };
}

/** 将用户从在线库勾选的插件源或模型源写入本地配置。 */
export function importWebSources(
  db: StudioDb,
  input: {
    plugins?: string[];
    models?: CatalogModel[];
    overwriteModels?: boolean;
  },
): WebSourcesImportResult {
  const overwriteModels = input.overwriteModels === true;
  let addedPlugins = 0;
  let addedModels = 0;
  let updatedModels = 0;
  let skipped = 0;

  db.transaction(() => {
    const existingPluginSet = new Set(pluginSources(db).map((repo) => repo.toLowerCase()));
    for (const rawRepo of input.plugins ?? []) {
      const parsed = pluginRepoSchema.safeParse(rawRepo);
      if (!parsed.success) {
        skipped += 1;
        continue;
      }
      const key = parsed.data.toLowerCase();
      if (existingPluginSet.has(key)) {
        skipped += 1;
        continue;
      }
      changeSource(db, { kind: 'savePluginSource', repo: parsed.data });
      existingPluginSet.add(key);
      addedPlugins += 1;
    }

    const catalogMap = new Map(
      modelCatalog(registeredModels(db)).map(({ model }) => [dependencyKey(model), model]),
    );
    const catalogModelSchema = modelSchema.omit({ cache: true });
    for (const rawModel of input.models ?? []) {
      const parsed = catalogModelSchema.safeParse(rawModel);
      if (!parsed.success) {
        skipped += 1;
        continue;
      }
      const key = dependencyKey(parsed.data);
      const existing = catalogMap.get(key);
      if (existing) {
        if (existing.url === parsed.data.url || !overwriteModels) {
          skipped += 1;
          continue;
        }
        registerModel(db, parsed.data, false);
        catalogMap.set(key, { ...parsed.data, cache: false });
        updatedModels += 1;
      } else {
        registerModel(db, parsed.data, false);
        catalogMap.set(key, { ...parsed.data, cache: false });
        addedModels += 1;
      }
    }
  });

  return { addedPlugins, addedModels, updatedModels, skipped };
}

/**
 * 从网站或便携包导入工作流时，自动添加依赖的插件源、云 GPU 共享插件清单与缺失的模型源。
 * 已有自定义模型地址保持不覆盖，避免破坏用户自配镜像；同名目录插件冲突时跳过并记录。
 */
export function applyWorkflowExternalDependencies(
  db: StudioDb,
  input: {
    plugins?: string[];
    modelSources?: CatalogModel[];
  },
): WorkflowDependencyApplyResult {
  let addedPluginSources = 0;
  let addedCloudPlugins = 0;
  let addedModelSources = 0;
  const skippedPlugins: string[] = [];

  db.transaction(() => {
    const existingSources = new Set(pluginSources(db).map((repo) => repo.toLowerCase()));
    const existingInstalledManifest = new Set(
      cloudPlugins(db)
        .filter((item) => item.installed)
        .map((item) => item.repo.toLowerCase()),
    );

    for (const rawRepo of input.plugins ?? []) {
      const parsed = pluginRepoSchema.safeParse(rawRepo);
      if (!parsed.success) continue;
      const repo = parsed.data;
      const key = repo.toLowerCase();
      if (!existingSources.has(key)) {
        changeSource(db, { kind: 'savePluginSource', repo });
        existingSources.add(key);
        addedPluginSources += 1;
      }
      if (!existingInstalledManifest.has(key)) {
        try {
          setCloudPlugin(db, repo, true);
          existingInstalledManifest.add(key);
          addedCloudPlugins += 1;
        } catch {
          skippedPlugins.push(repo);
        }
      }
    }

    const catalogMap = new Map(
      modelCatalog(registeredModels(db)).map(({ model }) => [dependencyKey(model), model]),
    );
    const catalogModelSchema = modelSchema.omit({ cache: true });
    for (const rawModel of input.modelSources ?? []) {
      const parsed = catalogModelSchema.safeParse(rawModel);
      if (!parsed.success) continue;
      const key = dependencyKey(parsed.data);
      if (catalogMap.has(key)) continue;
      registerModel(db, parsed.data, false);
      catalogMap.set(key, { ...parsed.data, cache: false });
      addedModelSources += 1;
    }
  });

  return {
    addedPluginSources,
    addedCloudPlugins,
    addedModelSources,
    skippedPlugins,
  };
}

/** 拉取在线平台的工作流列表（已附带解析后的依赖插件与模型下载源）。 */
export async function fetchWebWorkflows(
  options: { baseUrl?: string; fetchFn?: typeof fetch } = {},
) {
  const baseUrl = resolveHubBaseUrl(options.baseUrl);
  const raw = await fetchHubJson(`${baseUrl}/api/workflows`, options.fetchFn);
  const items: WebWorkflowItem[] = Array.isArray(raw.items)
    ? raw.items
        .map((item) => webWorkflowItemSchema.safeParse(item))
        .filter((result) => result.success)
        .map((result) => result.data)
    : [];
  return { baseUrl, items };
}

/** 按 slug 拉取单条在线工作流并转换为可直接载入编辑器的草稿及依赖源。 */
export async function fetchWebWorkflowBySlug(input: {
  slug: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  baseUrl: string;
  item: WebWorkflowItem;
  draft: PortableWorkflowDraft;
}> {
  const baseUrl = resolveHubBaseUrl(input.baseUrl);
  const slug = input.slug.trim();
  assert(slug, 'WEB_HUB_INVALID_SLUG', '缺少工作流标识 slug。');
  const raw = await fetchHubJson(
    `${baseUrl}/api/workflows?slug=${encodeURIComponent(slug)}`,
    input.fetchFn,
  );
  const candidate = raw.item ?? raw;
  const parsedItem = webWorkflowItemSchema.safeParse(candidate);
  assert(parsedItem.success, 'WEB_HUB_INVALID_RESPONSE', '在线工作流数据缺少必要字段，无法导入。');
  const draft = parseWebHubWorkflowRecord(parsedItem.data as unknown as Record<string, unknown>);
  assert(
    draft,
    'WEB_HUB_UNSUPPORTED_WORKFLOW',
    '该在线工作流暂未包含可导入的 ComfyUI / MK 工作流模板 JSON。',
  );
  return {
    baseUrl,
    item: parsedItem.data,
    draft,
  };
}
