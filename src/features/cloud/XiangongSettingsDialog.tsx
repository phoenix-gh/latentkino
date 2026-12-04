/** 仙宫云实例设置弹窗：整合连接配置、SSH 环境探测、共享插件安装与模型下载。 */
import React, { useEffect, useRef, useState } from 'react';
import { Cable, FolderSearch, HardDrive, Plug, RefreshCw, RotateCw } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { uiText } from '../../renderer/i18n/text';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import type {
  CatalogModel,
  LibraryChange,
  SourceTab,
  XiangongLibraryChange,
} from '../../shared/colab-library';
import type { ComfyService } from '../../shared/domain';
import { HeaderEditor } from '../settings/ProviderEditor';
import { ColabLibraryPanel } from './ColabLibraryPanel';
import type { CloudService } from './service';
import { INSTANCE_STATUS, type CloudRuntime, type XiangongComfyState } from './types';
import './colab-settings.css';

const settingsPages = {
  connection: { label: '连接配置', icon: Cable },
  plugins: { label: '插件列表', icon: Plug },
  models: { label: '模型列表', icon: HardDrive },
} as const;

type SettingsPage = keyof typeof settingsPages;
const pageKeys = Object.keys(settingsPages) as SettingsPage[];

type Props = {
  service: ComfyService;
  runtime?: CloudRuntime;
  initialState?: XiangongComfyState;
  busy: boolean;
  registeredModels: CatalogModel[];
  pluginSources: string[];
  onSources: (tab: SourceTab) => void;
  onNotice: (message: string) => void;
  onClose: () => void;
  onSave: (input: Parameters<CloudService['updateConnection']>[0]) => Promise<void>;
};

export function XiangongSettingsDialog({
  service,
  runtime,
  initialState,
  busy,
  registeredModels,
  pluginSources,
  onSources,
  onNotice,
  onClose,
  onSave,
}: Props) {
  const [view, setView] = useState<SettingsPage>('connection');
  const [name, setName] = useState(service.name);
  const [url, setUrl] = useState(service.baseUrl);
  const [headers, setHeaders] = useState(service.headers);
  const [comfyDir, setComfyDir] = useState(service.cloud?.comfyDir ?? '');
  const [comfyState, setComfyState] = useState<XiangongComfyState | undefined>(initialState);
  const [inspecting, setInspecting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [libraryRequests, setLibraryRequests] = useState(0);
  const mounted = useRef(true);
  const inspectedOnOpen = useRef(false);

  const instanceStatus = runtime?.instance?.status;
  const instanceRunning = instanceStatus === 'running';
  const statusLabel = INSTANCE_STATUS[instanceStatus ?? ''] ?? '尚未读取';
  const dirty =
    name !== service.name ||
    url !== service.baseUrl ||
    comfyDir.trim() !== (service.cloud?.comfyDir ?? '') ||
    JSON.stringify(headers) !== JSON.stringify(service.headers);
  const queueActive =
    libraryRequests > 0 ||
    !!comfyState?.preparingGeneration ||
    !!comfyState?.downloadingModel ||
    !!comfyState?.restartingComfy ||
    !!comfyState?.pluginJobs.some((job) => job.status === 'running' || job.status === 'queued');

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    return registerUnsavedChanges(() => dirty);
  }, [dirty]);

  useEffect(() => {
    let live = true;
    async function loadState() {
      try {
        const next = await unwrap(window.studio.cloud.xiangongState({ serviceId: service.id }));
        if (live) setComfyState(next);
      } catch {
        /* 实例刚被删除时忽略轮询错误。 */
      }
    }
    void loadState();
    const interval = queueActive || comfyState?.task ? 1000 : 5000;
    const timer = setInterval(() => void loadState(), interval);
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'cloud.updated') void loadState();
    });
    return () => {
      live = false;
      clearInterval(timer);
      unsubscribe();
    };
  }, [service.id, queueActive, comfyState?.task]);

  useEffect(() => {
    if (!instanceRunning || comfyState?.environment || inspectedOnOpen.current) return;
    inspectedOnOpen.current = true;
    void inspectEnvironment(true);
  }, [instanceRunning, comfyState?.environment]);

  async function inspectEnvironment(silent = false) {
    if (inspecting) return;
    setInspecting(true);
    try {
      const next = await unwrap(window.studio.cloud.xiangongInspect({ serviceId: service.id }));
      if (mounted.current) {
        setComfyState(next);
        if (!silent) onNotice(uiText('已更新仙宫云 ComfyUI 环境信息'));
      }
    } catch (error) {
      if (mounted.current && !silent) {
        onNotice(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (mounted.current) setInspecting(false);
    }
  }

  async function restartComfy() {
    if (restarting) return;
    setRestarting(true);
    try {
      const result = await unwrap(
        window.studio.cloud.xiangongRestartComfy({ serviceId: service.id }),
      );
      if (mounted.current) {
        onNotice(
          result.restarted
            ? uiText('ComfyUI 已重启并就绪')
            : uiText('当前有任务运行中，任务完成后将自动重启 ComfyUI'),
        );
        const next = await unwrap(window.studio.cloud.xiangongState({ serviceId: service.id }));
        if (mounted.current) setComfyState(next);
      }
    } catch (error) {
      if (mounted.current) onNotice(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setRestarting(false);
    }
  }

  async function executeLibraryChange(change: XiangongLibraryChange) {
    setLibraryRequests((count) => count + 1);
    try {
      const result = await unwrap(
        window.studio.cloud.xiangongLibrary({ serviceId: service.id, change }),
      );
      if (mounted.current && !result.cancelled) {
        if (change.kind === 'downloadModel') {
          onNotice(uiText('模型已就绪 · ') + change.name);
        } else if (change.kind === 'plugin' || change.kind === 'syncPlugins') {
          if (result.restarted) {
            onNotice(uiText('插件已更新并重启 ComfyUI'));
          } else if (result.restartPending) {
            onNotice(uiText('插件已更新，任务完成后将自动重启 ComfyUI'));
          } else if (result.applied) {
            onNotice(uiText('插件状态已同步'));
          } else {
            onNotice(uiText('共享插件清单已保存，实例运行时自动应用'));
          }
        }
      }
      return !result.cancelled;
    } catch (error) {
      if (mounted.current) onNotice(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      try {
        const next = await unwrap(window.studio.cloud.xiangongState({ serviceId: service.id }));
        if (mounted.current) setComfyState(next);
      } catch {
        /* 忽略关闭时的刷新错误。 */
      }
      if (mounted.current) setLibraryRequests((count) => count - 1);
    }
  }

  async function handleLibraryChange(change: LibraryChange): Promise<boolean> {
    if (
      change.kind === 'plugin' ||
      change.kind === 'downloadModel' ||
      change.kind === 'cancelModelDownload'
    ) {
      return executeLibraryChange(change);
    }
    return false;
  }

  async function handleCancelPlugin(id: string) {
    try {
      const next = await unwrap(
        window.studio.cloud.xiangongCancelPlugin({ serviceId: service.id, id }),
      );
      if (mounted.current) setComfyState(next);
    } catch (error) {
      if (mounted.current) onNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleClose() {
    if (!busy && (!dirty || (await confirmAction(uiText('放弃尚未保存的连接设置？'))))) {
      onClose();
    }
  }

  async function handleSaveConnection() {
    await onSave({
      serviceId: service.id,
      revision: service.revision,
      name,
      baseUrl: url,
      headers,
      comfyDir: comfyDir.trim() || undefined,
    });
  }

  const environment = comfyState?.environment;
  const plugins = comfyState?.plugins ?? [];

  return (
    <Modal
      title={uiText('云 GPU 连接设置')}
      wide
      onClose={handleClose}
      headerActions={
        <span className="colab-phase" data-running={instanceRunning}>
          {uiText(statusLabel)}
        </span>
      }
    >
      <div className="colab-settings">
        <nav className="colab-nav" aria-label={uiText('仙宫云设置导航')}>
          {pageKeys.map((key) => {
            const { label, icon: Icon } = settingsPages[key];
            return (
              <button
                type="button"
                key={key}
                aria-current={view === key ? 'page' : undefined}
                onClick={() => setView(key)}
              >
                <Icon size={16} aria-hidden="true" />
                {uiText(label)}
              </button>
            );
          })}
        </nav>

        <section className="colab-page" aria-label={uiText(settingsPages[view].label)}>
          <header className="colab-page-heading">
            <h3>{uiText(settingsPages[view].label)}</h3>
            {(view === 'plugins' || view === 'models') && (
              <Button small onClick={() => onSources(view)}>
                {view === 'plugins' ? uiText('管理插件源') : uiText('管理模型源')}
              </Button>
            )}
          </header>

          {view === 'connection' ? (
            <>
              <p className="muted">{uiText('仙宫云 · 实例 {0}', service.cloud?.instanceId)}</p>
              <Field label={uiText('连接名称')}>
                <Input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
              </Field>
              <Field label={uiText('ComfyUI 访问地址')}>
                <Input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={busy}
                  placeholder="https://…"
                />
              </Field>
              <Field
                label={uiText('ComfyUI 目录（可选）')}
                hint={uiText('留空时通过 SSH 从运行中的 ComfyUI 进程自动探测目录与 Python 环境。')}
              >
                <Input
                  value={comfyDir}
                  onChange={(e) => setComfyDir(e.target.value)}
                  disabled={busy}
                  placeholder="/root/ComfyUI"
                />
              </Field>
              <HeaderEditor headers={headers} onChange={setHeaders} />

              <div className="colab-config">
                <section>
                  <FolderSearch />
                  <div>
                    <h4>{uiText('SSH 环境探测')}</h4>
                    {environment ? (
                      <>
                        <p>{uiText('ComfyUI 目录：{0}', environment.comfyDir)}</p>
                        <p>{uiText('Python：{0}', environment.pythonPath)}</p>
                        <p>{uiText('模型目录：{0}', environment.modelsDir)}</p>
                      </>
                    ) : (
                      <p>
                        {instanceRunning
                          ? uiText('点击「探测环境」通过仙宫云 SSH 读取 ComfyUI 目录与已装插件。')
                          : uiText('开机后可通过仙宫云 SSH 自动管理插件安装与模型下载。')}
                      </p>
                    )}
                    {comfyState?.restartPending && (
                      <p>{uiText('插件已变更，等待当前任务完成后自动重启 ComfyUI。')}</p>
                    )}
                  </div>
                  <div className="colab-section-actions">
                    <Button
                      small
                      disabled={!instanceRunning || inspecting || queueActive}
                      onClick={() => void inspectEnvironment(false)}
                    >
                      <RefreshCw size={14} />
                      {inspecting ? uiText('探测中…') : uiText('探测环境')}
                    </Button>
                    {comfyState?.restartPending && (
                      <Button
                        small
                        disabled={!instanceRunning || restarting || comfyState.restartingComfy}
                        onClick={() => void restartComfy()}
                      >
                        <RotateCw size={14} />
                        {restarting || comfyState.restartingComfy
                          ? uiText('重启中…')
                          : uiText('重试重启 ComfyUI')}
                      </Button>
                    )}
                  </div>
                </section>
              </div>

              <div className="modal-actions">
                <Button disabled={busy} onClick={() => void handleClose()}>
                  {uiText('取消')}
                </Button>
                <Button
                  primary
                  disabled={busy || !name.trim() || !url.trim()}
                  onClick={() => void handleSaveConnection()}
                >
                  {uiText('保存连接')}
                </Button>
              </div>
            </>
          ) : (
            <>
              {view === 'plugins' && (
                <p className="muted">
                  {uiText(
                    '插件清单与 Google Colab 等云 GPU 平台共用；已安装在仙宫云磁盘的插件持久保留，新装插件会在无任务时自动重启 ComfyUI。',
                  )}
                </p>
              )}
              {view === 'plugins' && comfyState?.restartPending && (
                <div className="colab-prerequisite">
                  {uiText('插件已变更，等待当前任务完成后将自动重启 ComfyUI。')}
                  <Button
                    small
                    disabled={!instanceRunning || restarting || comfyState.restartingComfy}
                    onClick={() => void restartComfy()}
                  >
                    {restarting || comfyState.restartingComfy
                      ? uiText('重启中…')
                      : uiText('立即检查并重启')}
                  </Button>
                </div>
              )}
              {view === 'models' && !instanceRunning && (
                <div className="colab-prerequisite">
                  {uiText(
                    '请先启动仙宫云实例后再手动下载模型；提交视频任务时也会自动补齐缺失模型。',
                  )}
                </div>
              )}
              <ColabLibraryPanel
                view={view}
                library={{ plugins, models: [] }}
                registeredModels={registeredModels}
                pluginSources={pluginSources}
                hasWorkspace={true}
                disabled={busy || !!comfyState?.restartingComfy}
                runtimeRunning={instanceRunning}
                modelJobs={comfyState?.modelJobs ?? []}
                queuedJobIds={comfyState?.queuedJobIds ?? []}
                downloadProgress={comfyState?.progress}
                queueDisabled={
                  busy ||
                  !!comfyState?.restartingComfy ||
                  (!!comfyState?.task &&
                    !comfyState.downloadingModel &&
                    !comfyState.preparingGeneration &&
                    !comfyState.pluginJobs.some((job) => job.status === 'running'))
                }
                pluginJobs={comfyState?.pluginJobs ?? []}
                cancelPlugin={handleCancelPlugin}
                save={handleLibraryChange}
                showDriveCache={false}
                showStartupList={false}
                runtimeTargetName="仙宫云实例"
                installedRepos={environment?.installedRepos}
                installedFolders={environment?.installedFolders}
                onSyncMissing={() =>
                  executeLibraryChange({ kind: 'syncPlugins' }).then(() => undefined)
                }
              />
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
