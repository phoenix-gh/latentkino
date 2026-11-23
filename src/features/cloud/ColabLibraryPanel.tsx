import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../../renderer/ui';
import { confirmAction } from '../../renderer/dialogs';
import {
  modelCatalog,
  dependencyKey,
  type CatalogModel,
  type LibraryChange,
  type ColabLibrary,
  type ModelDownloadJob,
  type PluginJob,
} from '../../shared/colab-library';

type Props = {
  view: 'plugins' | 'models';
  library: ColabLibrary;
  registeredModels: CatalogModel[];
  pluginSources: string[];
  hasWorkspace: boolean;
  disabled: boolean;
  runtimeRunning: boolean;
  modelJobs: ModelDownloadJob[];
  queuedJobIds: string[];
  downloadProgress?: string;
  queueDisabled: boolean;
  pluginJobs: PluginJob[];
  cancelPlugin: (id: string) => Promise<void>;
  save: (change: LibraryChange) => Promise<boolean>;
};
function modelDownloadStatus(
  job: ModelDownloadJob | undefined,
  queuedJobIds: string[],
  progress?: string,
) {
  switch (job?.status) {
    case 'queued':
      return '排队中 · 第 ' + (queuedJobIds.indexOf(job.id) + 1) + ' 位';
    case 'running':
      return progress || '正在准备下载…';
    case 'failed':
      return job.error ? '下载失败 · ' + job.error : '下载失败';
    case 'done':
      return '下载完成';
    case 'cancelled':
      return '已取消';
  }
}
export function ColabLibraryPanel({
  view,
  library,
  registeredModels,
  pluginSources,
  hasWorkspace,
  disabled,
  runtimeRunning,
  modelJobs,
  queuedJobIds,
  downloadProgress,
  queueDisabled,
  pluginJobs,
  cancelPlugin,
  save,
}: Props) {
  const [selectedLog, setSelectedLog] = useState('');
  const running = pluginJobs.find((job) => job.status === 'running');
  const log = pluginJobs.find((job) => job.id === selectedLog) ?? running ?? pluginJobs.at(-1);
  const logView = useRef<HTMLPreElement>(null);
  const logText = log?.lines.join('\n') ?? '';
  useEffect(() => {
    if (logView.current) logView.current.scrollTop = logView.current.scrollHeight;
  }, [logText]);
  async function removePlugin(repo: string) {
    if (await confirmAction('删除插件目录 ' + repo.split('/').pop() + '？'))
      await save({ kind: 'plugin', repo, installed: false });
  }
  const repositories = new Map(pluginSources.map((url) => [url.toLowerCase(), url]));
  for (const plugin of library.plugins)
    if (plugin.installed) repositories.set(plugin.repo.toLowerCase(), plugin.repo);
  for (const job of pluginJobs)
    if (job.status === 'running' || job.status === 'queued')
      repositories.set(job.repo.toLowerCase(), job.repo);
  const savedModels = new Map(library.models.map((model) => [dependencyKey(model), model]));
  const models = modelCatalog(registeredModels);
  const repos = [...repositories.values()];
  return view === 'plugins' ? (
    <>
      <div className="colab-list-heading">
        <h4>插件目录</h4>
        <span>{library.plugins.filter((plugin) => plugin.installed).length} 个已加入</span>
      </div>
      <div className="colab-library-list">
        {repos.map((repo) => {
          const job = pluginJobs.find((item) => item.repo.toLowerCase() === repo.toLowerCase());
          const enabled = library.plugins.some(
            (item) => item.repo.toLowerCase() === repo.toLowerCase() && item.installed,
          );
          return (
            <div key={repo} role="group" aria-label={repo.replace('https://github.com/', '')}>
              <div className="colab-resource-name" title={repo}>
                <strong>{repo.split('/').at(-1)}</strong>
                <small>{repo.split('/').at(-2)}</small>
              </div>
              {!job && (
                <small className="colab-membership" data-included={enabled}>
                  {enabled ? '已加入' : '可安装'}
                </small>
              )}
              {job && (
                <button
                  type="button"
                  className="colab-job-status"
                  onClick={() => {
                    setSelectedLog(job.id);
                    logView.current?.scrollIntoView({ block: 'nearest' });
                  }}
                  title="查看插件执行日志"
                >
                  {job.status === 'running'
                    ? job.installed
                      ? '安装中…'
                      : '删除中…'
                    : job.status === 'queued'
                      ? '排队中 · 第 ' + (queuedJobIds.indexOf(job.id) + 1) + ' 位'
                      : job.status === 'failed'
                        ? '失败 · 查看日志'
                        : job.status === 'cancelled'
                          ? '已取消'
                          : '查看日志'}
                </button>
              )}
              {job?.status === 'queued' ? (
                <Button small onClick={() => void cancelPlugin(job.id)}>
                  取消排队
                </Button>
              ) : (
                <Button
                  small
                  disabled={queueDisabled || job?.status === 'running'}
                  onClick={() =>
                    enabled
                      ? void removePlugin(repo)
                      : void save({ kind: 'plugin', repo, installed: true })
                  }
                >
                  {job?.status === 'running' ? '执行中' : enabled ? '移除' : '安装'}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {log && (
        <>
          <div className="colab-log-heading">
            <h4>插件执行日志 · {log.repo.split('/').pop()}</h4>
            {selectedLog && running && running.id !== selectedLog && (
              <Button small onClick={() => setSelectedLog('')}>
                查看当前任务
              </Button>
            )}
          </div>
          <pre ref={logView} aria-label="插件执行日志" className="colab-log">
            {logText || (log.status === 'cancelled' ? '任务已取消' : '等待执行')}
          </pre>
        </>
      )}
    </>
  ) : (
    <>
      <div className="colab-list-heading">
        <h4>已收录模型</h4>
        {hasWorkspace && <span>{library.models.length} 个已加入开机清单</span>}
      </div>
      <div className="colab-library-list">
        {models.map(({ model: preset, size }) => {
          const key = dependencyKey(preset);
          const saved = savedModels.get(key);
          const model = preset;
          const job = modelJobs.find(
            (item) => item.category === model.category && item.name === model.name,
          );
          const status = modelDownloadStatus(job, queuedJobIds, downloadProgress);
          const detail = [model.category, size, status].filter(Boolean).join(' · ');
          return (
            <div key={key} role="group" aria-label={key}>
              <div className="colab-resource-name" title={model.url}>
                <strong>{model.name}</strong>
                <small className="colab-model-detail" title={detail}>
                  {detail}
                </small>
              </div>
              {saved && (
                <label>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={saved.cache}
                    onChange={(event) =>
                      void save({
                        kind: 'selectModel',
                        category: model.category,
                        name: model.name,
                        cache: event.target.checked,
                      })
                    }
                  />{' '}
                  保存到 Drive
                </label>
              )}
              {job?.status === 'queued' ? (
                <Button
                  key="cancel"
                  small
                  onClick={() => save({ kind: 'cancelModelDownload', id: job.id })}
                >
                  取消排队
                </Button>
              ) : (
                <Button
                  key="download"
                  small
                  disabled={queueDisabled || !runtimeRunning || job?.status === 'running'}
                  title={runtimeRunning ? '下载到当前 Colab 运行时' : '请先启动 Colab 运行时'}
                  onClick={() =>
                    save({ kind: 'downloadModel', category: model.category, name: model.name })
                  }
                >
                  {job?.status === 'running'
                    ? '下载中…'
                    : job?.status === 'failed'
                      ? '重试下载'
                      : '立即下载'}
                </Button>
              )}
              <Button
                small
                disabled={disabled || !hasWorkspace}
                onClick={() =>
                  void save(
                    saved
                      ? { kind: 'removeModel', category: model.category, name: model.name }
                      : {
                          kind: 'selectModel',
                          name: model.name,
                          category: model.category,
                          cache: false,
                        },
                  )
                }
              >
                {saved ? '移出开机清单' : '加入开机清单'}
              </Button>
            </div>
          );
        })}
      </div>
    </>
  );
}
