import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import React, { useEffect, useState, useRef } from 'react';
import { ColabLibraryPanel } from './ColabLibraryPanel';
import { CloudSessionFacts, CloudSessionHistory } from './CloudSessionStats';
import { ColabTunnelSettings } from './ColabTunnelSettings';
import {
  colabScriptActions,
  colabScriptLabels as scriptLabels,
  type ColabScriptAction,
} from '../../shared/colab-scripts';
import type { CatalogModel, LibraryChange, SourceTab } from '../../shared/colab-library';
import {
  Cable,
  ChevronDown,
  Clock,
  Cloud,
  Cpu,
  FolderOpen,
  HardDrive,
  LoaderCircle,
  Play,
  Plug,
  Power,
  Settings2,
  Square,
  Terminal,
  UserRound,
} from 'lucide-react';
import './colab-settings.css';
import { Button, Modal, copyText, unwrap } from '../../renderer/ui';
import { Button as UiButton } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { Input } from '../../components/ui/input';
import { confirmAction } from '../../renderer/dialogs';
import { NoticeToast } from '../../renderer/NoticeToast';
import { NativeSelect } from '../../components/ui/native-select';
import type { ColabService } from './colab-service';
import { colabSpecLabel, type ColabSpec } from '../../shared/colab-runtime';

const phases = { off: '已关机', starting: '正在开机', running: '运行中', stopping: '正在释放' };
const settingsPages = {
  connection: { label: '连接配置', icon: Cable },
  scripts: { label: '环境脚本', icon: Terminal },
  plugins: { label: '插件列表', icon: Plug },
  models: { label: '模型列表', icon: HardDrive },
} as const;
type SettingsPage = keyof typeof settingsPages;
const pageKeys = Object.keys(settingsPages) as SettingsPage[];

export function ColabPanel({
  settingsOpen,
  onEdit,
  onClose,
  onConfiguredChange,
  removeConnection,
  refreshRequest,
  registeredModels,
  pluginSources,
  onSources,
  refreshSettings,
}: {
  settingsOpen: boolean;
  onEdit: () => void;
  onClose: () => void;
  removeConnection: React.ReactNode;
  onConfiguredChange: (configured: boolean) => void;
  refreshRequest: number;
  registeredModels: CatalogModel[];
  pluginSources: string[];
  onSources: (tab: SourceTab) => void;
  refreshSettings: () => Promise<void>;
}) {
  const [state, setState] = useState<ReturnType<ColabService['state']>>();
  const [specs, setSpecs] = useState<ColabSpec[]>([]);
  const [notice, setNotice] = useState('');
  const [manualBusy, setBusy] = useState(false);
  const [libraryRequests, setLibraryRequests] = useState(0);
  const queueActive =
    libraryRequests > 0 ||
    !!state?.preparingGeneration ||
    !!state?.downloadingModel ||
    !!state?.pluginJobs?.some((job) => job.status === 'running' || job.status === 'queued');
  const busy = manualBusy || queueActive;
  const [authorizationUrl, setAuthorizationUrl] = useState('');
  const [buildError, setBuildError] = useState('');
  const [view, setView] = useState<SettingsPage>('connection');
  const [logOrder, setLogOrder] = useState<readonly ColabScriptAction[]>(colabScriptActions);
  const logView = useRef<HTMLPreElement>(null);
  // 后台分别保留三个脚本最近一次的输出，当前执行的脚本放在日志末尾以便跟随进度。
  const logText = logOrder
    .flatMap((script) => {
      const lines = state?.logs?.[script];
      return lines?.length ? [`【${scriptLabels[script]}】\n${lines.join('\n')}`] : [];
    })
    .join('\n\n');
  useEffect(() => {
    if (logView.current) logView.current.scrollTop = logView.current.scrollHeight;
  }, [logText, settingsOpen, view]);
  const [workLabel, setWorkLabel] = useState('');
  const active = useRef(false);
  const pendingPoll = useRef<Promise<void> | undefined>(undefined);
  const api = window.studio.cloud;
  const mounted = useRef(false);
  const lastRemoteRefresh = useRef(refreshRequest);
  const lastStoppedRetryId = useRef('');
  const phase = state?.phase;
  const bootRetry = state?.bootRetry;
  const retryingBoot = bootRetry?.status === 'attempting' || bootRetry?.status === 'waiting';
  const configured = state && !!state.email;
  useEffect(() => {
    if (configured !== undefined) onConfiguredChange(configured);
  }, [configured, onConfiguredChange]);
  useEffect(() => {
    if (
      bootRetry?.status === 'stopped' &&
      bootRetry.error &&
      lastStoppedRetryId.current !== bootRetry.id
    ) {
      lastStoppedRetryId.current = bootRetry.id;
      setNotice(uiText('高级开机已停止：') + bootRetry.error);
    }
  }, [bootRetry?.id, bootRetry?.status, bootRetry?.error]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const interval = workLabel || state?.task || queueActive || retryingBoot ? 1000 : 5000;
    let live = true;
    async function readState(reportError: boolean) {
      try {
        const saved = await unwrap(api.colabState());
        if (live) setState(saved);
      } catch (error) {
        if (live && reportError) setNotice(error instanceof Error ? error.message : String(error));
      }
    }
    void readState(true);
    const timer = setInterval(() => void readState(false), interval);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, workLabel, state?.task, queueActive, retryingBoot, refreshRequest]);
  useEffect(() => {
    if (!state?.email) return;
    let live = true;
    void unwrap(api.colabSpecs())
      .then((value) => {
        if (live) setSpecs(value);
      })
      .catch((error) => {
        if (live) setNotice(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [api, state?.email]);
  useEffect(() => {
    const requested = lastRemoteRefresh.current !== refreshRequest;
    lastRemoteRefresh.current = refreshRequest;
    if (!phase || phase === 'off' || queueActive || retryingBoot) return;
    let live = true;
    async function refreshInBackground() {
      try {
        const value = await unwrap(api.colabRefresh());
        if (live && !active.current) setState(value);
      } catch (error) {
        if (live && !active.current) {
          const saved = await unwrap(api.colabState()).catch(() => undefined);
          if (!live || active.current) return;
          if (saved) setState(saved);
          setNotice(error instanceof Error ? error.message : String(error));
        }
      } finally {
        pendingPoll.current = undefined;
      }
    }
    const refresh = () => {
      if (!active.current && !pendingPoll.current) pendingPoll.current = refreshInBackground();
    };
    if (requested) refresh();
    const timer = setInterval(refresh, phase === 'running' ? 30000 : 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, phase, queueActive, retryingBoot, refreshRequest]);
  useEffect(() => setBuildError(''), [state?.runtimeId, state?.workspace?.id]);
  async function act(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      // 后台轮询不锁界面；用户已点击的操作等在途刷新释放后台锁后执行。
      await pendingPoll.current;
      await action();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      try {
        setState(await unwrap(api.colabState()));
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error));
      } finally {
        active.current = false;
        setBusy(false);
      }
    }
  }
  async function saveLibrary(change: LibraryChange) {
    if (
      change.kind === 'plugin' ||
      change.kind === 'downloadModel' ||
      change.kind === 'cancelModelDownload'
    ) {
      setLibraryRequests((count) => count + 1);
      try {
        await pendingPoll.current;
        const result = await unwrap(api.colabLibrary(change));
        if (mounted.current && !result.cancelled) {
          if (change.kind === 'downloadModel') setNotice(uiText('模型已就绪 · ') + change.name);
          if (change.kind === 'plugin')
            setNotice(
              result.applied ? uiText('插件目录已更新') : uiText('清单已保存，下次启动时应用'),
            );
        }
        return !result.cancelled;
      } catch (error) {
        if (mounted.current) setNotice(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        try {
          const next = await unwrap(api.colabState());
          if (mounted.current) setState(next);
        } catch (error) {
          if (mounted.current) setNotice(String(error));
        }
        if (mounted.current) setLibraryRequests((count) => count - 1);
      }
    }
    let saved = false;
    await act(async () => {
      await unwrap(api.colabLibrary(change));
      saved = true;
      setNotice(uiText('模型列表已保存'));
    });
    return saved;
  }
  async function connect(pickFiles = false) {
    await act(async () => {
      const unsubscribe = window.studio.subscribe((event) => {
        if (event.type === 'colab.authorizationLink' && mounted.current)
          setAuthorizationUrl(event.url);
      });
      try {
        const connected = pickFiles
          ? await unwrap(api.colabPickDrive())
          : await unwrap(api.colabConnect());
        if (connected) await refreshSettings();
        // 同一账号补授权限后邮箱没有变化，需要重新读取之前被拒绝的机型列表。
        if (!pickFiles && connected?.email && connected.email === state?.email)
          setSpecs(await unwrap(api.colabSpecs()));
      } finally {
        unsubscribe();
        setAuthorizationUrl('');
      }
    });
  }
  async function runWorkflow(action: ColabScriptAction | 'tunnel', label: string) {
    await act(async () => {
      if (action !== 'tunnel') {
        setLogOrder((previous) => [...previous.filter((script) => script !== action), action]);
      }
      if (action === 'build') setBuildError('');
      setWorkLabel(label);
      try {
        await unwrap(api.colabWorkflow({ action }));
        setNotice(label + uiText('完成'));
      } catch (error) {
        if (action === 'build')
          setBuildError(error instanceof Error ? error.message : String(error));
        throw error;
      } finally {
        setWorkLabel('');
      }
    });
  }
  async function useAuthorizationLink(action: 'copy' | 'open' | 'cancel') {
    try {
      if (action === 'copy') {
        await copyText(authorizationUrl);
        setNotice(uiText('授权链接已复制'));
      } else {
        await unwrap(api.colabConnect({ action, url: authorizationUrl }));
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }
  async function shutdown() {
    if (
      !(await confirmAction(
        uiText('释放这台 Colab 运行时？正在运行的程序会终止，机器本地文件会被删除。'),
      ))
    )
      return;
    await act(async () => {
      await unwrap(api.colabStop());
    });
  }
  const selected = state?.spec;
  const connectionRequirement = !state?.driveGranted
    ? uiText('请先授权 Drive')
    : !state.workspace
      ? uiText('请先选择工作目录')
      : phase !== 'running'
        ? uiText('请先开机')
        : '';
  const scriptsDisabled = busy || !!state?.task || !!connectionRequirement;
  const scriptHints = {
    capture: uiText('将当前部署的源码、插件和 Python 环境打包到 Drive，保留手动修改。'),
    build: buildError || uiText('首次构建使用 CPU 运行时，完成后保存快照到 Drive。'),
    upgrade: state?.snapshot
      ? uiText('恢复已有快照，更新 ComfyUI 后保存新版本。')
      : uiText('请先构建快照'),
    start: !state?.snapshot
      ? uiText('请先构建快照')
      : !selected
        ? uiText('缺少机型信息')
        : uiText(
            '以 {0} 模式启动 ComfyUI，并连接本地隧道。',
            selected.variant === 'VARIANT_CPU' ? 'CPU' : '显卡',
          ),
  };
  const options =
    selected && !specs.some((spec) => JSON.stringify(spec) === JSON.stringify(selected))
      ? [selected, ...specs]
      : specs;
  // 视频任务代为开机时，分配失败会让机器回到关机；这里改为显示自动重试，避免用户误以为需要手动开机。
  const generationBoot = state?.generationBoot;
  const retryTime = generationBoot?.status === 'waiting' ? formatRetryTime(generationBoot) : '';
  const phaseLabel =
    bootRetry?.status === 'waiting'
      ? uiText('等待资源 · 已试 {0} 次', bootRetry.attempts)
      : bootRetry?.status === 'attempting' && phase !== 'stopping'
        ? uiText('正在尝试开机')
        : generationBoot?.status === 'waiting'
          ? uiText('等待自动开机')
          : generationBoot?.status === 'attempting' && phase !== 'stopping'
            ? uiText('任务正在开机')
            : phase
              ? uiText(phases[phase])
              : uiText('读取状态中');
  const generationBootHint = retryingBoot
    ? uiText('未分配到运行时每 3 秒自动重试，可从右侧菜单取消')
    : generationBoot?.status === 'waiting'
      ? uiText('视频任务本次未分配到 Colab，将在 {0} 自动重新开机；取消任务可停止重试。', retryTime)
      : generationBoot
        ? uiText('视频任务正在自动开机，无需手动操作。')
        : undefined;
  // 卡片底部直接显示当前文件的进度和排队数量，不再只放在悬浮说明里。
  const queuedDownloads = state?.queuedJobIds?.length ?? 0;
  const taskStatus = [
    uiText('{0}中', workLabel || state?.task || ''),
    state?.progress,
    queuedDownloads ? uiText('还有 {0} 个排队', queuedDownloads) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const bootBlocked = busy || retryingBoot || !state?.email || !selected || phase === 'starting';
  const bootButtonLabel = retryingBoot
    ? bootRetry?.status === 'waiting'
      ? uiText('等待资源 · 已试 {0} 次', bootRetry.attempts)
      : uiText('正在尝试开机…')
    : uiText('开机');
  const powerControl =
    (!phase || phase === 'off') && generationBoot ? (
      <Button small disabled title={generationBootHint}>
        {generationBoot.status === 'waiting'
          ? uiText('{0} 自动重试', retryTime)
          : uiText('自动开机中…')}
      </Button>
    ) : !phase || phase === 'off' || (phase === 'starting' && retryingBoot) ? (
      <div
        className="cloud-power"
        role="group"
        aria-label={uiText('开机控制')}
        data-working={retryingBoot || undefined}
      >
        <UiButton
          type="button"
          className="button cloud-power-main"
          disabled={bootBlocked}
          onClick={() =>
            void act(async () => {
              await unwrap(api.colabStart());
            })
          }
          title={
            retryingBoot
              ? uiText('未分配到运行时每 3 秒自动重试，可从右侧菜单取消')
              : uiText(bootButtonLabel)
          }
        >
          {retryingBoot ? (
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
          ) : (
            <Power size={15} aria-hidden="true" />
          )}
          <span aria-live="polite">{bootButtonLabel}</span>
        </UiButton>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={busy && !retryingBoot}
            render={
              <UiButton
                type="button"
                className="button cloud-power-menu"
                aria-label={uiText('开机选项')}
              />
            }
          >
            <ChevronDown size={14} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="cloud-power-options">
            <DropdownMenuItem
              disabled={bootBlocked}
              onSelect={() =>
                void act(async () => {
                  await unwrap(api.colabStart());
                })
              }
            >
              <Power size={15} />
              <span>{uiText('普通开机')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={bootBlocked}
              onSelect={() =>
                void act(async () => {
                  await unwrap(api.colabStartRetry());
                })
              }
            >
              <div>
                <span>{uiText('高级开机')}</span>
                <small>{uiText('未分配到运行时，每 3 秒自动重试')}</small>
              </div>
            </DropdownMenuItem>
            {retryingBoot && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() =>
                    void act(async () => {
                      await unwrap(api.colabCancelRetry());
                      setNotice(uiText('已取消后续开机尝试，已发出的命令仍以平台状态为准'));
                    })
                  }
                >
                  <Square size={14} />
                  <span>{uiText('取消开机')}</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    ) : (
      <Button small disabled={busy || phase !== 'running'} onClick={() => void shutdown()}>
        {uiText('关机并释放')}
      </Button>
    );
  const machineControls = (
    <>
      <NativeSelect
        aria-label={uiText('Colab 机器型号')}
        disabled={busy || retryingBoot || phase !== 'off'}
        value={selected ? JSON.stringify(selected) : ''}
        onChange={(event) => {
          const spec = JSON.parse(event.target.value);
          void act(async () => {
            await unwrap(api.colabSelect(spec));
          });
        }}
      >
        <option value="" disabled>
          {uiText('选择机型')}
        </option>
        {options.map((spec) => (
          <option key={JSON.stringify(spec)} value={JSON.stringify(spec)}>
            {uiText(colabSpecLabel(spec))}
          </option>
        ))}
      </NativeSelect>
      <Button
        small
        disabled={busy}
        onClick={() =>
          void act(async () => {
            await unwrap(api.colabRefresh());
            setSpecs(await unwrap(api.colabSpecs()));
          })
        }
      >
        {uiText('刷新状态')}
      </Button>
    </>
  );
  return (
    <>
      <NoticeToast message={notice} />
      {settingsOpen && !authorizationUrl && (
        <Modal
          wide
          title={uiText('Colab 设置')}
          onClose={onClose}
          headerActions={
            <span
              className="colab-phase"
              data-running={phase === 'running'}
              title={generationBootHint}
            >
              {phaseLabel}
            </span>
          }
        >
          <div className="colab-settings">
            <nav className="colab-nav" aria-label={uiText('Colab 设置导航')}>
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
                {(view === 'plugins' || view === 'models') && state?.workspace && (
                  <span title={uiText('当前 Drive 工作目录')}>
                    <FolderOpen size={14} />
                    {state.workspace.name}
                  </span>
                )}
                {(view === 'plugins' || view === 'models') && (
                  <Button small onClick={() => onSources(view)}>
                    {view === 'plugins' ? uiText('管理插件源') : uiText('管理模型源')}
                  </Button>
                )}
              </header>
              {view === 'connection' ? (
                <div className="colab-config">
                  <section>
                    <UserRound />
                    <div>
                      <h4>{uiText('Google 账号')}</h4>
                      <p>{state?.email ?? uiText('尚未连接 Google 账号')}</p>
                    </div>
                    <Button
                      small
                      primary={!state?.email}
                      disabled={busy || !state}
                      onClick={() => connect()}
                    >
                      {state?.email ? uiText('重新授权') : uiText('连接 Google 账号')}
                    </Button>
                  </section>
                  <section>
                    <FolderOpen />
                    <div>
                      <h4>{uiText('Drive 工作目录')}</h4>
                      <p>
                        {state?.workspace?.name ??
                          (state?.email
                            ? uiText('选择用于保存快照、插件和模型清单的目录')
                            : uiText('连接 Google 账号后可选择目录'))}
                      </p>
                      {state?.workspace && (
                        <p>
                          {state.snapshot
                            ? uiText('已初始化 · ') + state.snapshot.name
                            : uiText('待初始化 · 未找到可用快照')}
                        </p>
                      )}
                    </div>
                    <Button
                      small
                      primary={!!state?.email && !state.workspace}
                      disabled={busy || !state?.email}
                      onClick={() => connect(!!state?.driveGranted)}
                    >
                      {!state?.driveGranted
                        ? uiText('授权 Drive')
                        : state.workspace
                          ? uiText('更换工作目录')
                          : uiText('选择工作目录')}
                    </Button>
                  </section>
                  <section>
                    <Cpu />
                    <div>
                      <h4>{uiText('运行时机型')}</h4>
                      <p>
                        {!state?.email
                          ? uiText('连接账号后可选择机型')
                          : phase === 'off'
                            ? uiText('选择机型后即可开机')
                            : uiText('释放运行时后可更改机型')}
                      </p>
                      {state?.email && <div className="row colab-machine">{machineControls}</div>}
                    </div>
                    {(powerControl || removeConnection) && (
                      <div className="colab-section-actions">
                        {powerControl}
                        {removeConnection}
                      </div>
                    )}
                  </section>
                  <ColabTunnelSettings
                    port={state?.tunnelPort ?? null}
                    url={state?.localUrl}
                    busy={busy || !state || !!state.task}
                    canConnect={phase === 'running' && !!state?.driveGranted}
                    notify={setNotice}
                    onSave={(port) =>
                      act(async () => {
                        await unwrap(api.colabWorkflow({ action: 'setTunnelPort', port }));
                        setNotice(
                          port === null
                            ? uiText('隧道端口已设为自动分配')
                            : uiText('隧道端口已保存'),
                        );
                      })
                    }
                    onConnect={() => runWorkflow('tunnel', uiText('连接本地隧道'))}
                    onOpen={() =>
                      act(async () => {
                        await unwrap(api.colabOpenLocal());
                      })
                    }
                  />
                  <ColabPricingSection
                    hourlyCredits={state?.hourlyCredits}
                    sessions={state?.sessions ?? []}
                    busy={busy || !state}
                    onSave={(hourlyCredits) =>
                      act(async () => {
                        await unwrap(api.colabWorkflow({ action: 'setPricing', hourlyCredits }));
                        setNotice(
                          hourlyCredits === null
                            ? uiText('已清除单价配置')
                            : uiText('每小时积分单价已保存'),
                        );
                      })
                    }
                  />
                </div>
              ) : view !== 'scripts' ? (
                <>
                  {!state?.workspace && (
                    <div className="colab-prerequisite">
                      {view === 'plugins'
                        ? uiText('选择 Drive 工作目录后可安装插件。')
                        : uiText('选择 Drive 工作目录后可下载模型或加入开机清单。')}
                      <Button small onClick={() => setView('connection')}>
                        {uiText('前往连接配置')}
                      </Button>
                    </div>
                  )}
                  <ColabLibraryPanel
                    view={view}
                    registeredModels={registeredModels}
                    pluginSources={pluginSources}
                    hasWorkspace={!!state?.workspace}
                    library={state?.library ?? { plugins: [], models: [] }}
                    disabled={busy || !!state?.task}
                    runtimeRunning={phase === 'running'}
                    downloadProgress={state?.progress}
                    modelJobs={state?.modelJobs ?? []}
                    queuedJobIds={state?.queuedJobIds ?? []}
                    pluginJobs={state?.pluginJobs ?? []}
                    queueDisabled={
                      manualBusy ||
                      (!!state?.task &&
                        !state.downloadingModel &&
                        !state.uploadingModel &&
                        !state.preparingGeneration) ||
                      !state?.workspace
                    }
                    cancelPlugin={async (id) => {
                      try {
                        setState(await unwrap(api.colabCancelPlugin({ id })));
                      } catch (error) {
                        setNotice(error instanceof Error ? error.message : String(error));
                      }
                    }}
                    save={saveLibrary}
                  />
                </>
              ) : (
                <>
                  <div
                    role="group"
                    aria-label={uiText('运行环境脚本')}
                    className="colab-script-actions"
                  >
                    {colabScriptActions.map((script) => (
                      <Button
                        key={script}
                        primary={script === (state?.snapshot ? 'start' : 'build')}
                        disabled={
                          scriptsDisabled ||
                          ((script === 'start' || script === 'upgrade') && !state?.snapshot) ||
                          (script === 'start' && !selected)
                        }
                        title={connectionRequirement || scriptHints[script]}
                        onClick={() => runWorkflow(script, scriptLabels[script])}
                      >
                        {script === 'start' && <Play size={14} />}
                        {script === 'build' && buildError
                          ? uiText('重试构建快照')
                          : uiText(scriptLabels[script])}
                      </Button>
                    ))}
                  </div>
                  {connectionRequirement ? (
                    <div className="colab-prerequisite">
                      {connectionRequirement}
                      <Button small onClick={() => setView('connection')}>
                        {uiText('前往连接配置')}
                      </Button>
                    </div>
                  ) : !state?.snapshot ? (
                    <p className="muted">{uiText('首次使用请先构建快照，再启动 ComfyUI。')}</p>
                  ) : !selected ? (
                    <p className="muted">{uiText('启动 ComfyUI 需要运行时机型信息。')}</p>
                  ) : null}
                  <div className="colab-log-heading">
                    <h4>{uiText('执行日志')}</h4>
                    <span role="status">{state?.task ?? workLabel}</span>
                  </div>
                  <pre ref={logView} aria-label={uiText('环境脚本执行日志')} className="colab-log">
                    {logText || uiText('暂无执行记录')}
                  </pre>
                </>
              )}
            </section>
          </div>
        </Modal>
      )}
      {authorizationUrl && (
        <Modal
          title={uiText('Google 账号授权')}
          onClose={() => void useAuthorizationLink('cancel')}
        >
          <p>{uiText('请在这台电脑的浏览器中完成登录。')}</p>
          <Input
            aria-label={uiText('Google 授权链接')}
            readOnly
            value={authorizationUrl}
            onFocus={(event) => event.target.select()}
          />
          <div className="modal-actions">
            <Button onClick={() => void useAuthorizationLink('copy')}>{uiText('复制链接')}</Button>
            <Button primary onClick={() => void useAuthorizationLink('open')}>
              {uiText('在浏览器打开')}
            </Button>
          </div>
        </Modal>
      )}
      {configured && (
        <section className="panel cloud-card" aria-label={uiText('Google Colab 平台')}>
          <div className="section-heading">
            <div>
              <h2>
                <Cloud size={20} />
                Google Colab
              </h2>
              <p className="muted">{state.email}</p>
            </div>
            <Button small onClick={onEdit}>
              <Settings2 size={15} />
              {uiText('设置')}
            </Button>
          </div>
          <dl className="cloud-facts">
            <div>
              <dt>{uiText('运行状态')}</dt>
              <dd title={generationBootHint}>{phaseLabel}</dd>
            </div>
            <div>
              <dt>{uiText('机型')}</dt>
              <dd>{selected ? uiText(colabSpecLabel(selected)) : uiText('待选择')}</dd>
            </div>
            {state.workspace && (
              <div>
                <dt>{uiText('Drive 工作目录')}</dt>
                <dd>{state.workspace.name}</dd>
              </div>
            )}
            {state.runtimeId && (
              <div>
                <dt>{uiText('运行时 ID')}</dt>
                <dd>{state.runtimeId}</dd>
              </div>
            )}
            <CloudSessionFacts session={state.sessions?.[0]} />
          </dl>
          <footer className="cloud-card-footer">
            {powerControl}
            {(workLabel || state.task) && (
              <span role="status" className="colab-task-status" title={taskStatus}>
                {taskStatus}
              </span>
            )}
          </footer>
        </section>
      )}
    </>
  );
}

function formatRetryTime(boot: { nextAttemptAt: string }) {
  return new Date(boot.nextAttemptAt).toLocaleTimeString(getInterfaceLanguage(), {
    hour12: false,
  });
}

function ColabPricingSection({
  hourlyCredits,
  sessions,
  busy,
  onSave,
}: {
  hourlyCredits?: number;
  sessions: NonNullable<ReturnType<ColabService['state']>['sessions']>;
  busy: boolean;
  onSave: (hourlyCredits: number | null) => Promise<void>;
}) {
  const [draft, setDraft] = useState(hourlyCredits !== undefined ? String(hourlyCredits) : '');

  useEffect(() => {
    setDraft(hourlyCredits !== undefined ? String(hourlyCredits) : '');
  }, [hourlyCredits]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) {
      void onSave(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    void onSave(parsed);
  }

  return (
    <section className="colab-tunnel">
      <Clock />
      <div className="colab-tunnel-body">
        <div className="colab-tunnel-heading">
          <h4>{uiText('计费单价与运行统计')}</h4>
        </div>
        <p>{uiText('可选填写每小时消耗的计算单元（积分），用于按开机时长估算每次开机消耗。')}</p>
        <form className="colab-port-form" onSubmit={handleSubmit}>
          <label htmlFor="colab-hourly-credits">{uiText('每小时积分')}</label>
          <Input
            id="colab-hourly-credits"
            type="number"
            min="0"
            step="0.01"
            placeholder={uiText('留空不估算')}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button small type="submit" disabled={busy}>
            {uiText('保存单价')}
          </Button>
        </form>
        <CloudSessionHistory sessions={sessions} />
      </div>
    </section>
  );
}
