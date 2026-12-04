/** 在线源浏览与导入弹窗：支持从 Web 平台浏览导入插件源、模型源以及工作流（自动补齐依赖）。 */
import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, Search } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { uiText } from '../../renderer/i18n/text';
import { Button, Modal, unwrap } from '../../renderer/ui';
import {
  defaultPluginRepos,
  dependencyKey,
  modelCatalog,
  modelCategories,
  type SourceTab,
} from '../../shared/colab-library';
import type { Settings } from '../../shared/domain';
import type { PortableWorkflowDraft } from '../workflows/portable-workflow';
import type {
  WebModelSource,
  WebPluginSource,
  WebWorkflowItem,
  WorkflowDependencyApplyResult,
} from './web-hub';
import './download-sources.css';

export function formatDependencySummary(applied: WorkflowDependencyApplyResult): string {
  const parts: string[] = [];
  if (applied.addedPluginSources > 0) {
    parts.push(uiText('{0} 个插件源', applied.addedPluginSources));
  }
  if (applied.addedCloudPlugins > 0) {
    parts.push(uiText('{0} 个云 GPU 插件清单', applied.addedCloudPlugins));
  }
  if (applied.addedModelSources > 0) {
    parts.push(uiText('{0} 个模型源', applied.addedModelSources));
  }
  return parts.join('、');
}

export function WebSourceBrowserDialog({
  tab,
  settings,
  refresh,
  onNotice,
  onClose,
}: {
  tab: SourceTab;
  settings: Settings;
  refresh: () => Promise<void>;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const [plugins, setPlugins] = useState<WebPluginSource[]>([]);
  const [models, setModels] = useState<WebModelSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [importingKey, setImportingKey] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function loadSources() {
    setLoading(true);
    setError('');
    try {
      const result = await unwrap(window.studio.hub.listSources());
      if (!mounted.current) return;
      setPlugins(result.plugins);
      setModels(result.models);
    } catch (err) {
      if (mounted.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadSources();
  }, []);

  const localPlugins = new Set(
    (settings.pluginSources ?? defaultPluginRepos).map((repo) => repo.toLowerCase()),
  );
  const localModels = new Map(
    modelCatalog(settings.registeredModels ?? []).map(({ model }) => [dependencyKey(model), model]),
  );

  const search = query.trim().toLowerCase();
  const visiblePlugins = plugins.filter((item) => {
    if (!search) return true;
    return [item.name ?? '', item.repo, item.description, ...item.tags].some((text) =>
      text.toLowerCase().includes(search),
    );
  });
  const visibleModels = models.filter((item) => {
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
    if (!search) return true;
    return [item.name, item.category, item.url, item.description, ...item.tags].some((text) =>
      text.toLowerCase().includes(search),
    );
  });

  const newPlugins = visiblePlugins.filter((item) => !localPlugins.has(item.repo.toLowerCase()));
  const newModels = visibleModels.filter((item) => !localModels.has(dependencyKey(item)));

  async function importSinglePlugin(item: WebPluginSource) {
    setImportingKey(item.repo);
    try {
      const result = await unwrap(window.studio.hub.importSources({ plugins: [item.repo] }));
      await refresh();
      onNotice(
        result.addedPlugins > 0
          ? uiText('已导入插件源：{0}', item.name || item.repo.split('/').pop())
          : uiText('该插件源已在本地列表中'),
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setImportingKey('');
    }
  }

  async function importSingleModel(item: WebModelSource, overwrite: boolean) {
    const key = dependencyKey(item);
    setImportingKey(key);
    try {
      const result = await unwrap(
        window.studio.hub.importSources({
          models: [{ category: item.category, name: item.name, url: item.url }],
          overwriteModels: overwrite,
        }),
      );
      await refresh();
      onNotice(
        result.updatedModels > 0
          ? uiText('已更新本地模型源地址：{0}', item.name)
          : result.addedModels > 0
            ? uiText('已导入模型源：{0}', item.name)
            : uiText('该模型源已在本地列表中'),
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setImportingKey('');
    }
  }

  async function importAllNew() {
    setImportingKey('__all__');
    try {
      const result =
        tab === 'plugins'
          ? await unwrap(
              window.studio.hub.importSources({ plugins: newPlugins.map((item) => item.repo) }),
            )
          : await unwrap(
              window.studio.hub.importSources({
                models: newModels.map((item) => ({
                  category: item.category,
                  name: item.name,
                  url: item.url,
                })),
              }),
            );
      await refresh();
      const count = tab === 'plugins' ? result.addedPlugins : result.addedModels;
      onNotice(
        tab === 'plugins'
          ? uiText('已批量导入 {0} 个插件源到本地配置', count)
          : uiText('已批量导入 {0} 个模型源到本地配置', count),
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setImportingKey('');
    }
  }

  const title =
    tab === 'plugins' ? uiText('从在线库浏览并导入插件源') : uiText('从在线库浏览并导入模型源');
  const pendingNewCount = tab === 'plugins' ? newPlugins.length : newModels.length;

  return (
    <Modal title={title} wide onClose={onClose}>
      <div className="web-hub-dialog">
        <div className="web-hub-toolbar">
          <div className="download-source-search web-hub-search">
            <Search size={16} aria-hidden="true" />
            <Input
              aria-label={tab === 'plugins' ? uiText('搜索在线插件源') : uiText('搜索在线模型源')}
              placeholder={
                tab === 'plugins'
                  ? uiText('搜索插件名、仓库地址或说明')
                  : uiText('搜索模型名、分类或地址')
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {tab === 'models' && (
            <NativeSelect
              aria-label={uiText('筛选模型分类')}
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value)}
            >
              <option value="all">{uiText('全部分类')}</option>
              {modelCategories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </NativeSelect>
          )}
          <Button small disabled={loading} onClick={() => void loadSources()}>
            <RefreshCw size={14} />
            {loading ? uiText('加载中…') : uiText('刷新')}
          </Button>
          <Button
            small
            primary
            disabled={loading || !!importingKey || pendingNewCount === 0}
            onClick={() => void importAllNew()}
          >
            <Download size={14} />
            {uiText('导入全部新增（{0}）', pendingNewCount)}
          </Button>
        </div>

        {error && <p className="inline-error">{error}</p>}

        <div className="download-source-list web-hub-list">
          {loading ? (
            <p className="muted">{uiText('正在从在线源站读取列表…')}</p>
          ) : tab === 'plugins' ? (
            visiblePlugins.length ? (
              visiblePlugins.map((item) => {
                const imported = localPlugins.has(item.repo.toLowerCase());
                const busy = importingKey === item.repo || importingKey === '__all__';
                return (
                  <div
                    className="download-source-row"
                    key={item.repo}
                    role="group"
                    aria-label={item.repo.replace('https://github.com/', '')}
                  >
                    <div className="download-source-info">
                      <strong>{item.name || item.repo.split('/').pop()}</strong>
                      {item.description && <small>{item.description}</small>}
                      <span title={item.repo}>{item.repo}</span>
                    </div>
                    <div className="download-source-actions">
                      {imported ? (
                        <span className="web-hub-badge" data-imported="true">
                          {uiText('已导入')}
                        </span>
                      ) : (
                        <Button
                          small
                          primary
                          disabled={busy}
                          onClick={() => void importSinglePlugin(item)}
                        >
                          {busy ? uiText('导入中…') : uiText('导入')}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="muted">{uiText('在线库暂无匹配的插件源。')}</p>
            )
          ) : visibleModels.length ? (
            visibleModels.map((item) => {
              const key = dependencyKey(item);
              const existing = localModels.get(key);
              const sameUrl = existing?.url === item.url;
              const busy = importingKey === key || importingKey === '__all__';
              const detail = [item.category, item.sizeLabel, item.description]
                .filter(Boolean)
                .join(' · ');
              return (
                <div className="download-source-row" key={key} role="group" aria-label={key}>
                  <div className="download-source-info">
                    <strong>{item.name}</strong>
                    {detail && <small>{detail}</small>}
                    <span title={item.url}>{item.url}</span>
                  </div>
                  <div className="download-source-actions">
                    {sameUrl ? (
                      <span className="web-hub-badge" data-imported="true">
                        {uiText('已导入')}
                      </span>
                    ) : existing ? (
                      <Button
                        small
                        disabled={busy}
                        onClick={() => void importSingleModel(item, true)}
                      >
                        {busy ? uiText('更新中…') : uiText('更新地址')}
                      </Button>
                    ) : (
                      <Button
                        small
                        primary
                        disabled={busy}
                        onClick={() => void importSingleModel(item, false)}
                      >
                        {busy ? uiText('导入中…') : uiText('导入')}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <p className="muted">{uiText('在线库暂无匹配的模型源。')}</p>
          )}
        </div>

        <div className="modal-actions">
          <Button onClick={onClose}>{uiText('关闭')}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function WebWorkflowBrowserDialog({
  onImported,
  onNotice,
  onClose,
}: {
  onImported: (result: {
    draft: PortableWorkflowDraft;
    applied: WorkflowDependencyApplyResult;
  }) => Promise<void> | void;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<WebWorkflowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [importingSlug, setImportingSlug] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function loadWorkflows() {
    setLoading(true);
    setError('');
    try {
      const result = await unwrap(window.studio.hub.listWorkflows());
      if (!mounted.current) return;
      setItems(result.items);
    } catch (err) {
      if (mounted.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadWorkflows();
  }, []);

  async function handleImport(item: WebWorkflowItem) {
    setImportingSlug(item.slug);
    try {
      const fetched = await unwrap(window.studio.hub.fetchWorkflow({ slug: item.slug }));
      const applied = await unwrap(
        window.studio.hub.applyWorkflowDependencies({
          plugins: fetched.draft.pluginDependencies,
          modelSources: fetched.draft.modelSources,
        }),
      );
      await onImported({ draft: fetched.draft, applied });
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setImportingSlug('');
    }
  }

  const search = query.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (!search) return true;
    return [item.name, item.tagline, item.category, ...item.tags].some((text) =>
      text.toLowerCase().includes(search),
    );
  });

  return (
    <Modal title={uiText('从在线工作流库导入')} wide onClose={onClose}>
      <div className="web-hub-dialog">
        <div className="web-hub-toolbar">
          <div className="download-source-search web-hub-search">
            <Search size={16} aria-hidden="true" />
            <Input
              aria-label={uiText('搜索在线工作流')}
              placeholder={uiText('搜索工作流名称、简介或标签')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button small disabled={loading} onClick={() => void loadWorkflows()}>
            <RefreshCw size={14} />
            {loading ? uiText('加载中…') : uiText('刷新')}
          </Button>
        </div>

        {error && <p className="inline-error">{error}</p>}

        <div className="download-source-list web-hub-list">
          {loading ? (
            <p className="muted">{uiText('正在从在线工作流库读取列表…')}</p>
          ) : visible.length ? (
            visible.map((item) => {
              const busy = importingSlug === item.slug;
              const pluginCount = item.plugins.length;
              const modelCount = item.models.length;
              const meta = [
                item.vramRequirement,
                `v${item.version}`,
                pluginCount ? uiText('{0} 个依赖插件', pluginCount) : '',
                modelCount ? uiText('{0} 个依赖模型', modelCount) : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <div
                  className="download-source-row"
                  key={item.slug}
                  role="group"
                  aria-label={item.name}
                >
                  <div className="download-source-info">
                    <strong>{item.name}</strong>
                    {item.tagline && <small>{item.tagline}</small>}
                    {meta && <span>{meta}</span>}
                  </div>
                  <div className="download-source-actions">
                    <Button
                      small
                      primary
                      disabled={!!importingSlug}
                      onClick={() => void handleImport(item)}
                    >
                      <Download size={14} />
                      {busy ? uiText('导入中…') : uiText('导入工作流')}
                    </Button>
                  </div>
                </div>
              );
            })
          ) : (
            <p className="muted">{uiText('在线工作流库暂无匹配项。')}</p>
          )}
        </div>

        <div className="modal-actions">
          <Button onClick={onClose}>{uiText('关闭')}</Button>
        </div>
      </div>
    </Modal>
  );
}
