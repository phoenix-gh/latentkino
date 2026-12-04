import {
  defaultPluginRepos,
  dependencyKey,
  pluginRepoSchema,
  modelPresets,
  type CatalogModel,
  type CloudPluginEntry,
  type ColabLibrary,
  type SourceChange,
} from '../../shared/colab-library';
import { StudioError } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';

const catalogId = 'model-catalog';
const pluginCatalogId = 'plugin-catalog';
const pluginManifestId = 'cloud-plugin-manifest';

type LegacyLibraries = { workspace?: { id: string }; libraries?: Record<string, ColabLibrary> };
function legacyLibraries(db: StudioDb) {
  return db.get<LegacyLibraries>('preference', 'colab-machine')?.data;
}

export function registeredModels(db: StudioDb): CatalogModel[] {
  const saved = db.get<{ models: CatalogModel[] }>('preference', catalogId);
  if (saved) return saved.data.models;

  // 旧版把来源和开机清单一起保存。首次读取时合并历史来源，同名冲突沿用当前目录的地址。
  const legacy = legacyLibraries(db);
  const libraries = legacy?.libraries ?? {};
  const sources = new Map<string, CatalogModel>();
  const preferred = legacy?.workspace && libraries[legacy.workspace.id];
  for (const library of [...Object.values(libraries), ...(preferred ? [preferred] : [])]) {
    for (const { category, name, url } of library.models) {
      const source = { category, name, url };
      sources.set(dependencyKey(source), source);
    }
  }
  const models = [...sources.values()].filter(
    (source) =>
      !modelPresets.some(
        ({ model }) => dependencyKey(model) === dependencyKey(source) && model.url === source.url,
      ),
  );
  db.put('preference', catalogId, { models });
  return models;
}

// 只存用户增加和移除的地址，后续版本新增的内置仓库仍会出现在列表中。
function savePluginSources(db: StudioDb, repos: string[]) {
  const builtin = new Set(defaultPluginRepos.map((repo) => repo.toLowerCase()));
  const visible = new Set(repos.map((repo) => repo.toLowerCase()));
  db.put('preference', pluginCatalogId, {
    added: repos.filter((repo) => !builtin.has(repo.toLowerCase())),
    hidden: defaultPluginRepos
      .filter((repo) => !visible.has(repo.toLowerCase()))
      .map((repo) => repo.toLowerCase()),
  });
}

export function pluginSources(db: StudioDb): string[] {
  const saved = db.get<{ added: string[]; hidden: string[] }>('preference', pluginCatalogId)?.data;
  if (saved)
    return [
      ...defaultPluginRepos.filter((repo) => !saved.hidden.includes(repo.toLowerCase())),
      ...saved.added,
    ];
  const repos = new Map(defaultPluginRepos.map((repo) => [repo.toLowerCase(), repo]));
  for (const library of Object.values(legacyLibraries(db)?.libraries ?? {})) {
    for (const plugin of library.plugins) {
      const parsed = pluginRepoSchema.safeParse(plugin.repo);
      if (parsed.success && plugin.installed) repos.set(parsed.data.toLowerCase(), parsed.data);
    }
  }
  const all = [...repos.values()];
  savePluginSources(db, all);
  return all;
}

export function changeSource(db: StudioDb, change: SourceChange) {
  db.transaction(() => {
    if (change.kind === 'registerModel') return registerModel(db, change.model, change.createOnly);
    if (change.kind === 'removeModelSource') {
      const models = registeredModels(db).filter(
        (model) => dependencyKey(model) !== dependencyKey(change),
      );
      db.put('preference', catalogId, { models });
      return;
    }
    const sources = pluginSources(db);
    const previous = change.kind === 'removePluginSource' ? change.repo : change.previousRepo;
    const remaining = sources.filter((repo) => repo.toLowerCase() !== previous?.toLowerCase());
    if (change.kind === 'savePluginSource') {
      if (previous && remaining.length === sources.length)
        throw new StudioError('PLUGIN_SOURCE', '原插件源已移除，请刷新后重试。');
      if (remaining.some((repo) => repo.toLowerCase() === change.repo.toLowerCase()))
        throw new StudioError('PLUGIN_SOURCE', '该插件源已在列表中。');
      remaining.push(change.repo);
    }
    savePluginSources(db, remaining);
  });
}

export function registerModel(
  db: StudioDb,
  { category, name, url }: CatalogModel,
  createOnly = false,
) {
  const source = { category, name, url };
  const key = dependencyKey(source);
  db.transaction(() => {
    const models = registeredModels(db);
    const existing =
      models.find((model) => dependencyKey(model) === key) ??
      modelPresets.find(({ model }) => dependencyKey(model) === key)?.model;
    if (existing && createOnly)
      throw new StudioError('MODEL_SOURCE', '该分类已收录同名模型，可在列表中编辑地址。');
    if (existing?.url === url) return;
    db.put('preference', catalogId, {
      models: [...models.filter((model) => dependencyKey(model) !== key), source],
    });
  });
}

function pluginFolderName(repo: string) {
  return repo.split('/').pop()!.toLowerCase();
}

/** 跨云 GPU 平台（Colab、仙宫云等）共用的期望插件清单；首次读取时迁移旧版 Colab 目录内的选择。 */
export function cloudPlugins(db: StudioDb): CloudPluginEntry[] {
  const saved = db.get<{ plugins: CloudPluginEntry[] }>('preference', pluginManifestId);
  if (saved) return saved.data.plugins;

  const legacy = legacyLibraries(db);
  const libraries = legacy?.libraries ?? {};
  const preferred = legacy?.workspace && libraries[legacy.workspace.id];
  const merged = new Map<string, CloudPluginEntry>();
  for (const library of [...Object.values(libraries), ...(preferred ? [preferred] : [])]) {
    for (const plugin of library.plugins ?? []) {
      const parsed = pluginRepoSchema.safeParse(plugin.repo);
      if (!parsed.success) continue;
      merged.set(parsed.data.toLowerCase(), { repo: parsed.data, installed: !!plugin.installed });
    }
  }
  const plugins = [...merged.values()];
  db.put('preference', pluginManifestId, { plugins });
  return plugins;
}

/** 更新共享插件清单；新增安装项时检查同名目录冲突并自动补入插件源列表。 */
export function setCloudPlugin(db: StudioDb, repo: string, installed: boolean): CloudPluginEntry[] {
  const normalized = pluginRepoSchema.parse(repo);
  const folder = pluginFolderName(normalized);
  return db.transaction(() => {
    const current = cloudPlugins(db);
    if (
      installed &&
      current.some(
        (item) =>
          item.installed &&
          item.repo.toLowerCase() !== normalized.toLowerCase() &&
          pluginFolderName(item.repo) === folder,
      )
    ) {
      throw new StudioError('COLAB_PLUGIN', '已有插件使用相同目录名。');
    }
    if (
      installed &&
      !pluginSources(db).some((source) => source.toLowerCase() === normalized.toLowerCase())
    ) {
      changeSource(db, { kind: 'savePluginSource', repo: normalized });
    }
    const next = [
      ...current.filter((item) => item.repo.toLowerCase() !== normalized.toLowerCase()),
      { repo: normalized, installed },
    ];
    db.put('preference', pluginManifestId, { plugins: next });
    return next;
  });
}
