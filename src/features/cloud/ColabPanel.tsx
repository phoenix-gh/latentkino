import React, { useEffect, useState, useRef } from 'react';
import { ColabLibraryPanel } from './ColabLibraryPanel';
import { ColabTunnelSettings } from './ColabTunnelSettings';
import {
  colabScriptActions,
  colabScriptLabels as scriptLabels,
  type ColabScriptAction,
} from '../../shared/colab-scripts';
import type { CatalogModel, LibraryChange, SourceTab } from '../../shared/colab-library';
import {
  Cable,
  Cloud,
  Cpu,
  FolderOpen,
  HardDrive,
  Play,
  Plug,
  Settings2,
  Terminal,
  UserRound,
} from 'lucide-react';
import './colab-settings.css';
import { Button, Modal, copyText, unwrap } from '../../renderer/ui';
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
  const phase = state?.phase;
  const configured = state && !!state.email;
  useEffect(() => {
    if (configured !== undefined) onConfiguredChange(configured);
  }, [configured, onConfiguredChange]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const interval = workLabel || state?.task || queueActive ? 1000 : 5000;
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
  }, [api, workLabel, state?.task, queueActive, refreshRequest]);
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
    if (!phase || phase === 'off' || queueActive) return;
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
  }, [api, phase, queueActive, refreshRequest]);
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
          if (change.kind === 'downloadModel') setNotice('模型已就绪 · ' + change.name);
          if (change.kind === 'plugin')
            setNotice(result.applied ? '插件目录已更新' : '清单已保存，下次启动时应用');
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
      setNotice('模型列表已保存');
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
        setNotice(label + '完成');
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
        setNotice('授权链接已复制');
      } else {
        await unwrap(api.colabConnect({ action, url: authorizationUrl }));
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }
  async function shutdown() {
    if (
      !(await confirmAction('释放这台 Colab 运行时？正在运行的程序会终止，机器本地文件会被删除。'))
    )
      return;
    await act(async () => {
      await unwrap(api.colabStop());
    });
  }
  const selected = state?.spec;
  const connectionRequirement = !state?.driveGranted
    ? '请先授权 Drive'
    : !state.workspace
      ? '请先选择工作目录'
      : phase !== 'running'
        ? '请先开机'
        : '';
  const scriptsDisabled = busy || !!state?.task || !!connectionRequirement;
  const scriptHints = {
    capture: '将当前部署的源码、插件和 Python 环境打包到 Drive，保留手动修改。',
    build: buildError || '首次构建使用 CPU 运行时，完成后保存快照到 Drive。',
    upgrade: state?.snapshot ? '恢复已有快照，更新 ComfyUI 后保存新版本。' : '请先构建快照',
    start: !state?.snapshot
      ? '请先构建快照'
      : !selected
        ? '缺少机型信息'
        : `以 ${selected.variant === 'VARIANT_CPU' ? 'CPU' : '显卡'} 模式启动 ComfyUI，并连接本地隧道。`,
  };
  const options =
    selected && !specs.some((spec) => JSON.stringify(spec) === JSON.stringify(selected))
      ? [selected, ...specs]
      : specs;
  const powerControl =
    !phase || phase === 'off' ? (
      <Button
        small
        primary
        disabled={busy || !state?.email || !selected}
        onClick={() =>
          void act(async () => {
            await unwrap(api.colabStart());
          })
        }
      >
        开机
      </Button>
    ) : (
      <Button small disabled={busy || phase !== 'running'} onClick={() => void shutdown()}>
        关机并释放
      </Button>
    );
  const machineControls = (
    <>
      <NativeSelect
        aria-label="Colab 机器型号"
        disabled={busy || phase !== 'off'}
        value={selected ? JSON.stringify(selected) : ''}
        onChange={(event) => {
          const spec = JSON.parse(event.target.value);
          void act(async () => {
            await unwrap(api.colabSelect(spec));
          });
        }}
      >
        <option value="" disabled>
          选择机型
        </option>
        {options.map((spec) => (
          <option key={JSON.stringify(spec)} value={JSON.stringify(spec)}>
            {colabSpecLabel(spec)}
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
        刷新状态
      </Button>
    </>
  );
  return (
    <>
      <NoticeToast message={notice} />
      {settingsOpen && !authorizationUrl && (
        <Modal
          wide
          title="Colab 设置"
          onClose={onClose}
          headerActions={
            <span className="colab-phase" data-running={phase === 'running'}>
              {phase ? phases[phase] : '读取状态中'}
            </span>
          }
        >
          <div className="colab-settings">
            <nav className="colab-nav" aria-label="Colab 设置导航">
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
                    {label}
                  </button>
                );
              })}
            </nav>
            <section className="colab-page" aria-label={settingsPages[view].label}>
              <header className="colab-page-heading">
                <h3>{settingsPages[view].label}</h3>
                {(view === 'plugins' || view === 'models') && state?.workspace && (
                  <span title="当前 Drive 工作目录">
                    <FolderOpen size={14} />
                    {state.workspace.name}
                  </span>
                )}
                {(view === 'plugins' || view === 'models') && (
                  <Button small onClick={() => onSources(view)}>
                    {view === 'plugins' ? '管理插件源' : '管理模型源'}
                  </Button>
                )}
              </header>
              {view === 'connection' ? (
                <div className="colab-config">
                  <section>
                    <UserRound />
                    <div>
                      <h4>Google 账号</h4>
                      <p>{state?.email ?? '尚未连接 Google 账号'}</p>
                    </div>
                    <Button
                      small
                      primary={!state?.email}
                      disabled={busy || !state}
                      onClick={() => connect()}
                    >
                      {state?.email ? '重新授权' : '连接 Google 账号'}
                    </Button>
                  </section>
                  <section>
                    <FolderOpen />
                    <div>
                      <h4>Drive 工作目录</h4>
                      <p>
                        {state?.workspace?.name ??
                          (state?.email
                            ? '选择用于保存快照、插件和模型清单的目录'
                            : '连接 Google 账号后可选择目录')}
                      </p>
                      {state?.workspace && (
                        <p>
                          {state.snapshot
                            ? '已初始化 · ' + state.snapshot.name
                            : '待初始化 · 未找到可用快照'}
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
                        ? '授权 Drive'
                        : state.workspace
                          ? '更换工作目录'
                          : '选择工作目录'}
                    </Button>
                  </section>
                  <section>
                    <Cpu />
                    <div>
                      <h4>运行时机型</h4>
                      <p>
                        {!state?.email
                          ? '连接账号后可选择机型'
                          : phase === 'off'
                            ? '选择机型后即可开机'
                            : '释放运行时后可更改机型'}
                      </p>
                      {state?.email && <div className="row colab-machine">{machineControls}</div>}
                    </div>
                    {powerControl}
                    {removeConnection}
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
                        setNotice(port === null ? '隧道端口已设为自动分配' : '隧道端口已保存');
                      })
                    }
                    onConnect={() => runWorkflow('tunnel', '连接本地隧道')}
                    onOpen={() =>
                      act(async () => {
                        await unwrap(api.colabOpenLocal());
                      })
                    }
                  />
                </div>
              ) : view !== 'scripts' ? (
                <>
                  {!state?.workspace && (
                    <div className="colab-prerequisite">
                      {view === 'plugins'
                        ? '选择 Drive 工作目录后可安装插件。'
                        : '选择 Drive 工作目录后可下载模型或加入开机清单。'}
                      <Button small onClick={() => setView('connection')}>
                        前往连接配置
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
                      (!!state?.task && !state.downloadingModel && !state.preparingGeneration) ||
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
                  <div role="group" aria-label="运行环境脚本" className="colab-script-actions">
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
                        {script === 'build' && buildError ? '重试构建快照' : scriptLabels[script]}
                      </Button>
                    ))}
                  </div>
                  {connectionRequirement ? (
                    <div className="colab-prerequisite">
                      {connectionRequirement}
                      <Button small onClick={() => setView('connection')}>
                        前往连接配置
                      </Button>
                    </div>
                  ) : !state?.snapshot ? (
                    <p className="muted">首次使用请先构建快照，再启动 ComfyUI。</p>
                  ) : !selected ? (
                    <p className="muted">启动 ComfyUI 需要运行时机型信息。</p>
                  ) : null}
                  <div className="colab-log-heading">
                    <h4>执行日志</h4>
                    <span role="status">{state?.task ?? workLabel}</span>
                  </div>
                  <pre ref={logView} aria-label="环境脚本执行日志" className="colab-log">
                    {logText || '暂无执行记录'}
                  </pre>
                </>
              )}
            </section>
          </div>
        </Modal>
      )}
      {authorizationUrl && (
        <Modal title="Google 账号授权" onClose={() => void useAuthorizationLink('cancel')}>
          <p>请在这台电脑的浏览器中完成登录。</p>
          <Input
            aria-label="Google 授权链接"
            readOnly
            value={authorizationUrl}
            onFocus={(event) => event.target.select()}
          />
          <div className="modal-actions">
            <Button onClick={() => void useAuthorizationLink('copy')}>复制链接</Button>
            <Button primary onClick={() => void useAuthorizationLink('open')}>
              在浏览器打开
            </Button>
          </div>
        </Modal>
      )}
      {configured && (
        <section className="panel cloud-card" aria-label="Google Colab 平台">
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
              设置
            </Button>
          </div>
          <dl className="cloud-facts">
            <div>
              <dt>运行状态</dt>
              <dd>{phases[state.phase]}</dd>
            </div>
            <div>
              <dt>机型</dt>
              <dd>{selected ? colabSpecLabel(selected) : '待选择'}</dd>
            </div>
            {state.workspace && (
              <div>
                <dt>Drive 工作目录</dt>
                <dd>{state.workspace.name}</dd>
              </div>
            )}
            {state.runtimeId && (
              <div>
                <dt>运行时 ID</dt>
                <dd>{state.runtimeId}</dd>
              </div>
            )}
          </dl>
          <footer className="cloud-card-footer">
            {powerControl}
            {(workLabel || state.task) && (
              <span role="status" title={state.progress}>
                {workLabel || state.task}中
              </span>
            )}
          </footer>
        </section>
      )}
    </>
  );
}
