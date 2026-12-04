import { uiText } from '../../renderer/i18n/text';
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
  /** 仙宫云磁盘持久化，无需 Google Drive 缓存和开机模型清单。 */
  showDriveCache?: boolean;
  showStartupList?: boolean;
  runtimeTargetName?: string;
  installedRepos?: string[];
  installedFolders?: string[];
  onSyncMissing?: () => Promise<void>;
};
function modelDownloadStatus(
  job: ModelDownloadJob | undefined,
  queuedJobIds: string[],
  progress?: string,
) {
  switch (job?.status) {
    case 'queued':
      return uiText('排队中 · 第 {0} 位', queuedJobIds.indexOf(job.id) + 1);
    case 'running':
      return progress || uiText('正在准备下载…');
    case 'failed':
      return job.error ? uiText('下载失败 · ') + job.error : uiText('下载失败');
    case 'done':
      return uiText('下载完成');
    case 'cancelled':
      return uiText('已取消');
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
  showDriveCache = true,
  showStartupList = true,
  runtimeTargetName = 'Colab 运行时',
  installedRepos,
  installedFolders,
  onSyncMissing,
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
    if (await confirmAction(uiText('删除插件目录 ') + repo.split('/').pop() + '？'))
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
  const hasRemoteScan = installedRepos !== undefined || installedFolders !== undefined;
  const repoSet = new Set((installedRepos ?? []).map((item) => item.toLowerCase()));
  const folderSet = new Set((installedFolders ?? []).map((item) => item.toLowerCase()));
  const isPresentOnInstance = (repo: string) =>
    repoSet.has(repo.toLowerCase()) || folderSet.has(repo.split('/').pop()!.toLowerCase());
  const missingManifestCount = library.plugins.filter(
    (plugin) => plugin.installed && (!hasRemoteScan || !isPresentOnInstance(plugin.repo)),
  ).length;
  return view === 'plugins' ? (
    <>
      <div className="colab-list-heading">
        <h4>{uiText('插件目录')}</h4>
        <div className="row">
          <span>
            {uiText('{0} 个已加入', library.plugins.filter((plugin) => plugin.installed).length)}
          </span>
          {onSyncMissing && missingManifestCount > 0 && (
            <Button
              small
              disabled={queueDisabled || !runtimeRunning}
              title={
                runtimeRunning
                  ? uiText('将共享清单中未安装的插件自动安装到当前实例')
                  : uiText('请先启动{0}', runtimeTargetName)
              }
              onClick={() => void onSyncMissing()}
            >
              {uiText('同步缺失插件')}
            </Button>
          )}
        </div>
      </div>
      <div className="colab-library-list">
        {repos.map((repo) => {
          const job = pluginJobs.find((item) => item.repo.toLowerCase() === repo.toLowerCase());
          const enabled = library.plugins.some(
            (item) => item.repo.toLowerCase() === repo.toLowerCase() && item.installed,
          );
          const present = hasRemoteScan && isPresentOnInstance(repo);
          const membershipLabel = enabled
            ? hasRemoteScan
              ? present
                ? uiText('已加入 · 实例已装')
                : uiText('已加入 · 待安装')
              : uiText('已加入')
            : present
              ? uiText('实例已有')
              : uiText('可安装');
          return (
            <div key={repo} role="group" aria-label={repo.replace('https://github.com/', '')}>
              <div className="colab-resource-name" title={repo}>
                <strong>{repo.split('/').at(-1)}</strong>
                <small>{repo.split('/').at(-2)}</small>
              </div>
              {!job && (
                <small className="colab-membership" data-included={enabled || present}>
                  {membershipLabel}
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
                  title={uiText('查看插件执行日志')}
                >
                  {job.status === 'running'
                    ? job.installed
                      ? uiText('安装中…')
                      : uiText('删除中…')
                    : job.status === 'queued'
                      ? uiText('排队中 · 第 {0} 位', queuedJobIds.indexOf(job.id) + 1)
                      : job.status === 'failed'
                        ? uiText('失败 · 查看日志')
                        : job.status === 'cancelled'
                          ? uiText('已取消')
                          : uiText('查看日志')}
                </button>
              )}
              {job?.status === 'queued' ? (
                <Button small onClick={() => void cancelPlugin(job.id)}>
                  {uiText('取消排队')}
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
                  {job?.status === 'running'
                    ? uiText('执行中')
                    : enabled
                      ? uiText('移除')
                      : uiText('安装')}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {log && (
        <>
          <div className="colab-log-heading">
            <h4>{uiText('插件执行日志 · {0}', log.repo.split('/').pop())}</h4>
            {selectedLog && running && running.id !== selectedLog && (
              <Button small onClick={() => setSelectedLog('')}>
                {uiText('查看当前任务')}
              </Button>
            )}
          </div>
          <pre ref={logView} aria-label={uiText('插件执行日志')} className="colab-log">
            {logText || (log.status === 'cancelled' ? uiText('任务已取消') : uiText('等待执行'))}
          </pre>
        </>
      )}
    </>
  ) : (
    <>
      <div className="colab-list-heading">
        <h4>{uiText('已收录模型')}</h4>
        {showStartupList && hasWorkspace && (
          <span>{uiText('{0} 个已加入开机清单', library.models.length)}</span>
        )}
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
              {showDriveCache && saved && (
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
                  {uiText('保存到 Drive')}
                </label>
              )}
              {job?.status === 'queued' ? (
                <Button
                  key="cancel"
                  small
                  onClick={() => save({ kind: 'cancelModelDownload', id: job.id })}
                >
                  {uiText('取消排队')}
                </Button>
              ) : (
                <Button
                  key="download"
                  small
                  disabled={queueDisabled || !runtimeRunning || job?.status === 'running'}
                  title={
                    runtimeRunning
                      ? uiText('下载到当前{0}', runtimeTargetName)
                      : uiText('请先启动{0}', runtimeTargetName)
                  }
                  onClick={() =>
                    save({ kind: 'downloadModel', category: model.category, name: model.name })
                  }
                >
                  {job?.status === 'running'
                    ? uiText('下载中…')
                    : job?.status === 'failed'
                      ? uiText('重试下载')
                      : uiText('立即下载')}
                </Button>
              )}
              {showStartupList && (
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
                  {saved ? uiText('移出开机清单') : uiText('加入开机清单')}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
