import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
} from '../../components/ui/dropdown-menu';
import { Button as MenuButton } from '../../components/ui/button';
import { HeaderEditor } from '../settings/ProviderEditor';
import { CloudPowerButton } from './CloudPowerButton';
import React, { useEffect, useState, useRef } from 'react';
import {
  Cloud,
  Plus,
  RefreshCw,
  ExternalLink,
  Server,
  Clock,
  Settings2,
  Ellipsis,
} from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, Modal, Empty, Status, unwrap, type ViewProps } from '../../renderer/ui';
import type { Settings, ComfyService } from '../../shared/domain';
import {
  INSTANCE_STATUS,
  cloudKey,
  isBootRetryActive,
  type CloudAccount,
  type CloudInstance,
} from './types';
import type { CloudService } from './service';
type CloudData = ReturnType<CloudService['list']>;
export function CloudGpuPage({
  settings,
  onWorkflows,
  ...view
}: ViewProps & { settings: Settings; onWorkflows: () => void }) {
  const [data, setData] = useState<CloudData>(),
    [tab, setTab] = useState<'resources' | 'jobs'>('resources'),
    [platformOpen, setPlatformOpen] = useState(false),
    [connect, setConnect] = useState(false),
    [detail, setDetail] = useState<string>(),
    [notice, setNotice] = useState('');
  const [shutdownChoice, setShutdownChoice] = useState<{ serviceId: string; release: boolean }>(),
    [cancelTasks, setCancelTasks] = useState(false);
  const chooseShutdown = (serviceId: string, release: boolean) => {
    setCancelTasks(false);
    setShutdownChoice({ serviceId, release });
  };
  const [editingConnection, setEditingConnection] = useState<ComfyService>();
  const load = async () => setData(await unwrap(window.studio.cloud.list()));
  useEffect(() => {
    let live = true,
      running = false;
    const refresh = async (remote = false) => {
      if (running) return;
      running = true;
      try {
        const d = await unwrap(window.studio.cloud.list());
        if (remote)
          await Promise.allSettled(
            d.services
              .filter((s) => s.enabled)
              .map((s) => unwrap(window.studio.cloud.refresh({ serviceId: s.id }))),
          );
        if (live) setData(remote ? await unwrap(window.studio.cloud.list()) : d);
      } catch (e) {
        if (live) setNotice(String(e));
      } finally {
        running = false;
      }
    };
    void refresh(true);
    const timer = setInterval(() => void refresh(true), 10000);
    const unsubscribe = window.studio.subscribe((e) => {
      if (e.type === 'job.updated' || e.type === 'cloud.updated') void refresh();
    });
    return () => {
      live = false;
      clearInterval(timer);
      unsubscribe();
    };
  }, []);
  const action = (fn: () => Promise<unknown>) =>
    view.run(async () => {
      try {
        await fn();
        setNotice('');
      } finally {
        await load();
        await view.refresh();
      }
    });
  const refreshAll = () =>
    action(async () => {
      const results = await Promise.allSettled(
        (data?.services ?? [])
          .filter((s) => s.enabled)
          .map((s) => unwrap(window.studio.cloud.refresh({ serviceId: s.id }))),
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed) throw Error(`${failed} 个连接未能刷新，请查看实例卡片。`);
    });
  const selected = data?.services.find((s) => s.id === detail),
    runtime = selected?.cloud
      ? data?.runtimes.find((r) => r.id === cloudKey(selected.cloud!))
      : undefined;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>云 GPU</h1>
          <p>管理仙宫云实例，为视频任务准备 ComfyUI 执行环境。</p>
        </div>
        <div className="row">
          <Button disabled={view.busy} onClick={refreshAll}>
            <RefreshCw size={16} />
            刷新
          </Button>
          <Button primary onClick={() => setConnect(true)} disabled={!data?.platform.account}>
            <Plus size={16} />
            连接已有实例
          </Button>
        </div>
      </div>
      <div className="cloud-tabs">
        <Button primary={tab === 'resources'} onClick={() => setTab('resources')}>
          <Server size={16} />
          资源管理
        </Button>
        <Button primary={tab === 'jobs'} onClick={() => setTab('jobs')}>
          <Clock size={16} />
          任务队列
        </Button>
      </div>
      {notice && <p className="inline-notice">{notice}</p>}
      {tab === 'resources' && (
        <>
          <section className="cloud-platform" aria-label="仙宫云平台">
            <div className="cloud-platform-identity">
              <Cloud size={20} />
              <div>
                <strong>仙宫云</strong>
                <p className="muted">
                  {data?.platform.account
                    ? `已配置 · ${data.platform.account.name}`
                    : '未配置访问令牌'}
                </p>
              </div>
            </div>
            <Button small aria-label="仙宫云设置" onClick={() => setPlatformOpen(true)}>
              <Settings2 size={15} />
              设置
            </Button>
          </section>
          {!data?.services.length ? (
            <Empty
              title="连接已有的仙宫云实例"
              description="在仙宫云设置中填写访问令牌，然后选择已有实例连接。"
            >
              <Button
                primary
                onClick={() => (data?.platform.account ? setConnect(true) : setPlatformOpen(true))}
              >
                {data?.platform.account ? '连接已有实例' : '配置仙宫云'}
              </Button>
            </Empty>
          ) : (
            <div className="cloud-grid">
              {data.services.map((service) => {
                const binding = service.cloud!,
                  state = data.runtimes.find((r) => r.id === cloudKey(binding)),
                  health = data.health.find((h) => h.serviceId === service.id),
                  jobs = data.jobs.filter(
                    (j) =>
                      j.snapshot.serviceId === service.id &&
                      !['succeeded', 'failed', 'interrupted'].includes(j.status),
                  ),
                  retrying = isBootRetryActive(state),
                  pending = !!state?.operation,
                  status = retrying
                    ? state?.bootRetry?.status === 'waiting'
                      ? '等待 GPU'
                      : '尝试开机'
                    : state?.error
                      ? '状态待确认'
                      : (INSTANCE_STATUS[state?.instance?.status ?? ''] ?? '尚未读取');
                return (
                  <section
                    className="panel cloud-card"
                    key={service.id}
                    aria-label={`云实例：${service.name}`}
                  >
                    <div className="section-heading">
                      <div>
                        <h2>
                          <Cloud size={20} />
                          {service.name}
                        </h2>
                        <p className="muted">
                          仙宫云 · {data.accounts.find((a) => a.id === binding.accountId)?.name}
                        </p>
                      </div>
                      <div className="row">
                        <Button
                          small
                          disabled={view.busy}
                          onClick={() => setEditingConnection(service)}
                        >
                          连接设置
                        </Button>
                      </div>
                    </div>
                    <dl className="cloud-facts">
                      <div>
                        <dt>实例</dt>
                        <dd>
                          {status}
                          {pending && ' · 操作待完成'}
                        </dd>
                      </div>
                      <div>
                        <dt>ComfyUI</dt>
                        <dd>{health?.ready ? '已就绪' : (health?.message ?? '尚未检查连接')}</dd>
                      </div>
                      <div>
                        <dt>GPU</dt>
                        <dd>{state?.instance?.gpuModel ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>当前任务</dt>
                        <dd>{jobs.length} 个</dd>
                      </div>
                      {state?.instance?.pricePerHour !== undefined && (
                        <div>
                          <dt>平台小时价格</dt>
                          <dd>¥{state.instance.pricePerHour}</dd>
                        </div>
                      )}
                    </dl>
                    <div className="cloud-card-actions">
                      <CloudPowerButton
                        state={state}
                        busy={view.busy}
                        onBoot={(advanced) =>
                          action(() =>
                            unwrap(
                              advanced
                                ? window.studio.cloud.advancedBoot({ serviceId: service.id })
                                : window.studio.cloud.boot({ serviceId: service.id }),
                            ),
                          )
                        }
                        onCancel={() =>
                          action(() =>
                            unwrap(window.studio.cloud.cancelBoot({ serviceId: service.id })),
                          )
                        }
                      />
                      <Button
                        disabled={view.busy}
                        onClick={() =>
                          action(() =>
                            unwrap(window.studio.cloud.openComfy({ serviceId: service.id })),
                          )
                        }
                      >
                        <ExternalLink size={15} />
                        打开 ComfyUI
                      </Button>
                      <Button
                        disabled={view.busy || pending}
                        title="关机并释放 GPU"
                        aria-label="关机并释放 GPU"
                        onClick={() => chooseShutdown(service.id, true)}
                      >
                        关机
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <MenuButton
                            variant="ghost"
                            size="icon"
                            aria-label="更多实例操作"
                            disabled={view.busy}
                          >
                            <Ellipsis size={18} />
                          </MenuButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="cloud-more-menu">
                          <DropdownMenuItem
                            onSelect={() =>
                              void action(() =>
                                unwrap(window.studio.cloud.refresh({ serviceId: service.id })),
                              )
                            }
                          >
                            测试连接
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setDetail(service.id)}>
                            实例详情
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={onWorkflows}>工作流设置</DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuCheckboxItem
                            checked={settings.activeComfyServiceId === service.id}
                            disabled={!service.enabled}
                            onCheckedChange={(checked) =>
                              void action(() =>
                                unwrap(
                                  window.studio.settings.setActiveComfyService({
                                    serviceId: checked ? service.id : undefined,
                                  }),
                                ),
                              )
                            }
                          >
                            默认执行位置
                          </DropdownMenuCheckboxItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuCheckboxItem
                            checked={binding.autoShutdown}
                            onCheckedChange={(enabled) =>
                              void action(() =>
                                unwrap(
                                  window.studio.cloud.setAutoShutdown({
                                    serviceId: service.id,
                                    enabled,
                                  }),
                                ),
                              )
                            }
                          >
                            任务结束后自动关机
                          </DropdownMenuCheckboxItem>
                          <DropdownMenuCheckboxItem
                            checked={!!state?.shutdownRequested}
                            onCheckedChange={(enabled) =>
                              void action(() =>
                                unwrap(
                                  window.studio.cloud.scheduleShutdown({
                                    serviceId: service.id,
                                    enabled,
                                  }),
                                ),
                              )
                            }
                          >
                            本次完成后关机
                          </DropdownMenuCheckboxItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {(settings.activeComfyServiceId === service.id ||
                      binding.autoShutdown ||
                      state?.shutdownRequested) && (
                      <div className="cloud-active-options">
                        {settings.activeComfyServiceId === service.id && <span>默认执行</span>}
                        {binding.autoShutdown && <span>自动关机</span>}
                        {state?.shutdownRequested && (
                          <span>
                            <Clock size={12} />
                            本次完成后关机
                          </span>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          <p className="muted cloud-footnote">
            完成后关机需要应用保持运行。开关机命令需等待平台执行；关机释放 GPU
            后，磁盘存储仍可能计费。
          </p>
        </>
      )}
      {tab === 'jobs' &&
        (!data?.jobs.length ? (
          <Empty
            title="还没有云生成任务"
            description="将云实例设为执行位置后，从视频工作台提交生成。"
          />
        ) : (
          <div className="settings-list">
            {data.jobs.map((job) => (
              <section className="panel" key={job.id}>
                <div className="section-heading">
                  <div>
                    <h3>{job.snapshot.workflow.name}</h3>
                    <p className="muted">
                      {job.snapshot.execution?.serviceName ??
                        data.services.find((s) => s.id === job.snapshot.serviceId)?.name}{' '}
                      · {new Date(job.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <Status value={job.status} />
                </div>
                <p>{job.snapshot.description || job.snapshot.prompt.slice(0, 120)}</p>
                {job.error && <p className="inline-notice">{job.error}</p>}
                <small className="muted">
                  任务 {job.id}
                  {job.remotePromptId && ` · 远端 ${job.remotePromptId}`}
                </small>
              </section>
            ))}
          </div>
        ))}
      {shutdownChoice && (
        <Modal
          title="关闭云实例"
          onClose={() => {
            if (!view.busy) setShutdownChoice(undefined);
          }}
        >
          <p>
            {data?.services.find((s) => s.id === shutdownChoice.serviceId)?.name} ·{' '}
            {shutdownChoice.release ? '关机并释放 GPU' : '关机并保留 GPU'}
          </p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={cancelTasks}
              disabled={view.busy}
              onChange={(e) => setCancelTasks(e.target.checked)}
            />
            取消此实例所有任务
          </label>
          <p className="muted">
            {cancelTasks
              ? '将取消此实例的本地待提交任务、清空 ComfyUI 队列并中断正在运行的任务，包括其他入口提交的任务。已保存的结果会保留。'
              : '只有本地任务和 ComfyUI 队列均已空闲时才关机。'}
          </p>
          <p className="muted">
            {shutdownChoice.release
              ? '释放 GPU 后，磁盘存储仍可能计费。'
              : '保留 GPU 仍可能继续计费。'}
          </p>
          <div className="modal-actions">
            <Button disabled={view.busy} onClick={() => setShutdownChoice(undefined)}>
              返回
            </Button>
            <Button
              primary
              disabled={view.busy}
              loading={view.busy}
              onClick={() =>
                action(async () => {
                  await unwrap(window.studio.cloud.shutdown({ ...shutdownChoice, cancelTasks }));
                  setShutdownChoice(undefined);
                })
              }
            >
              {view.busy
                ? cancelTasks
                  ? '正在取消任务并关机…'
                  : '正在关机…'
                : cancelTasks
                  ? '取消所有任务并关机'
                  : '确认关机'}
            </Button>
          </div>
        </Modal>
      )}
      {platformOpen && (
        <PlatformSettingsEditor
          busy={view.busy}
          account={data?.platform.account}
          onClose={() => setPlatformOpen(false)}
          onSave={(input) =>
            action(async () => {
              await unwrap(window.studio.cloud.savePlatformSettings(input));
              setPlatformOpen(false);
            })
          }
        />
      )}
      {editingConnection && (
        <ExistingConnectionEditor
          service={editingConnection}
          busy={view.busy}
          onClose={() => setEditingConnection(undefined)}
          onSave={(input) =>
            action(async () => {
              await unwrap(window.studio.cloud.updateConnection(input));
              setEditingConnection(undefined);
            })
          }
        />
      )}
      {connect && data?.platform.account && (
        <ConnectionEditor
          accountId={data.platform.account.id}
          onClose={() => setConnect(false)}
          onSave={(input) =>
            action(async () => {
              await unwrap(window.studio.cloud.connect(input));
              setConnect(false);
            })
          }
        />
      )}
      {selected && (
        <Modal title="云实例详情" drawer onClose={() => setDetail(undefined)}>
          <h3>{selected.name}</h3>
          <p>实例 ID：{selected.cloud!.instanceId}</p>
          <p className="cloud-url">ComfyUI：{selected.baseUrl}</p>
          <p className="muted">此连接由云 GPU 配置管理，模型与工作流中仅显示连接信息。</p>
          <Button
            disabled={view.busy || !!runtime?.operation}
            onClick={() => chooseShutdown(selected.id, false)}
          >
            关机保留 GPU
          </Button>
          {runtime?.operation && (
            <>
              <p className="inline-notice">
                命令{runtime.operation.uncertain ? '结果待确认' : '已发送，等待状态更新'}
                。若长时间没有变化，请先在仙宫云控制台核对。
              </p>
              <Button
                onClick={() => {
                  if (
                    confirm(
                      '已在仙宫云控制台确认上一条命令未执行，清除待确认状态？之后可以重新操作。',
                    )
                  )
                    return action(() =>
                      unwrap(window.studio.cloud.acknowledge({ serviceId: selected.id })),
                    );
                }}
              >
                已核对，清除待确认命令
              </Button>
            </>
          )}
          <h3>关联工作流</h3>
          {settings.workflows
            .filter((w) => w.serviceId === selected.id)
            .map((w) => (
              <p key={w.id}>{w.name}</p>
            ))}
          <Button onClick={onWorkflows}>前往工作流设置</Button>
          <h3>操作记录</h3>
          {runtime?.events
            .slice()
            .reverse()
            .map((e, i) => (
              <p key={i}>
                <small>{new Date(e.at).toLocaleString()}</small>
                <br />
                {e.message}
              </p>
            ))}
        </Modal>
      )}
    </>
  );
}
function useFormUnloadGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
}
function PlatformSettingsEditor({
  account,
  busy,
  onClose,
  onSave,
}: {
  account?: CloudAccount;
  busy: boolean;
  onClose: () => void;
  onSave: (input: Parameters<CloudService['savePlatformSettings']>[0]) => Promise<void>;
}) {
  const [name, setName] = useState(account?.name ?? ''),
    [token, setToken] = useState(''),
    [lookup, setLookup] = useState(''),
    [retry, setRetry] = useState(0);
  const customName = useRef(!!account?.name && !['未设定昵称', '仙宫云'].includes(account.name)),
    currentToken = useRef('');
  useFormUnloadGuard(!!token || name !== (account?.name ?? ''));
  useEffect(() => {
    if (!token.trim() && !account) {
      setLookup('');
      return;
    }
    let active = true;
    setLookup('正在获取账号名称…');
    const timer = setTimeout(() => {
      void unwrap(window.studio.cloud.lookupAccountName({ id: account?.id, token }))
        .then((result) => {
          if (!active || currentToken.current !== token) return;
          if (!customName.current) setName(result.name);
          setLookup(`已获取平台昵称：${result.name}`);
        })
        .catch(() => {
          if (active && currentToken.current === token)
            setLookup('获取失败，请检查令牌后重试，或手动填写账号名称。');
        });
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, account?.id, retry]);
  return (
    <Modal title="仙宫云设置" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({ id: account?.id, revision: account?.revision, name, token });
        }}
      >
        <Field
          label="访问令牌"
          hint={
            account
              ? '留空使用已保存的令牌，填写后自动获取账号名称。'
              : '填写后自动获取账号名称，令牌仅加密保存在本机。'
          }
        >
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => {
              currentToken.current = e.target.value;
              setToken(e.target.value);
              if (!customName.current) setName('');
            }}
            required={!account}
          />
        </Field>
        <Field label="账号名称（可选）" hint="自动读取仙宫云昵称，也可以手动修改。">
          <Input
            value={name}
            placeholder="自动获取账号名称"
            onChange={(e) => {
              customName.current = !!e.target.value.trim();
              setName(e.target.value);
            }}
          />
        </Field>
        {lookup && (
          <p className="muted" role="status">
            {lookup}
            {lookup.startsWith('获取失败') && (
              <Button small onClick={() => setRetry((n) => n + 1)}>
                重新获取
              </Button>
            )}
          </p>
        )}
        <div className="modal-actions">
          <Button onClick={onClose}>取消</Button>
          <Button primary type="submit" disabled={busy}>
            {busy ? '正在保存…' : '保存设置'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionEditor({
  accountId,
  onClose,
  onSave,
}: {
  accountId: string;
  onClose: () => void;
  onSave: (input: Parameters<CloudService['connect']>[0]) => Promise<void>;
}) {
  const [instances, setInstances] = useState<CloudInstance[]>([]),
    [instanceId, setInstanceId] = useState(''),
    [name, setName] = useState(''),
    [url, setUrl] = useState(''),
    [auth, setAuth] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false);
  useFormUnloadGuard(!!url || !!auth);
  useEffect(() => {
    let live = true;
    setInstances([]);
    setInstanceId('');
    setName('');
    setUrl('');
    setAuth('');
    setLoading(true);
    setError('');
    void unwrap(window.studio.cloud.instances({ accountId }))
      .then((list) => {
        if (live) {
          setInstances(list);
          setInstanceId(list[0]?.id ?? '');
          setName(list[0]?.gpuModel ?? '');
          setUrl(list[0]?.webUrl ?? '');
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [accountId]);
  return (
    <Modal title="连接已有仙宫云实例" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({
            accountId,
            instanceId,
            name,
            baseUrl: url,
            headers: auth
              ? [{ name: 'Authorization', value: auth, enabled: true, sensitive: true }]
              : [],
            autoShutdown: false,
          });
        }}
      >
        <Field label="已有实例">
          <NativeSelect
            value={instanceId}
            onChange={(e) => {
              const selected = instances.find((i) => i.id === e.target.value);
              setInstanceId(e.target.value);
              setName(selected?.gpuModel ?? '');
              setUrl(selected?.webUrl ?? '');
              setAuth('');
            }}
          >
            <option value="">{loading ? '正在读取…' : '请选择实例'}</option>
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} · {INSTANCE_STATUS[i.status] ?? i.status}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {error && <p className="inline-error">{error}</p>}
        {!loading && !error && !instances.length && <p>此账号暂无已有实例。</p>}
        <Field label="连接名称" hint="选择实例后自动使用 GPU 型号，可修改。">
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field
          label="ComfyUI 访问地址"
          hint="自动使用实例的 ComfyUI 地址；平台未提供时可手动填写。"
        >
          <Input
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
        </Field>
        <Field
          label="ComfyUI Authorization（可选）"
          hint="与仙宫云访问令牌分别保存。保存后可在云 GPU 的连接设置中管理请求头。"
        >
          <Input
            type="password"
            autoComplete="off"
            value={auth}
            onChange={(e) => setAuth(e.target.value)}
          />
        </Field>
        <div className="modal-actions">
          <Button onClick={onClose}>取消</Button>
          <Button
            primary
            type="submit"
            disabled={loading || !instanceId || !name.trim() || !url.trim()}
          >
            保存连接
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ExistingConnectionEditor({
  service,
  busy,
  onClose,
  onSave,
}: {
  service: ComfyService;
  busy: boolean;
  onClose: () => void;
  onSave: (input: Parameters<CloudService['updateConnection']>[0]) => Promise<void>;
}) {
  const [name, setName] = useState(service.name),
    [url, setUrl] = useState(service.baseUrl),
    [headers, setHeaders] = useState(service.headers);
  const dirty =
    name !== service.name ||
    url !== service.baseUrl ||
    JSON.stringify(headers) !== JSON.stringify(service.headers);
  useFormUnloadGuard(dirty);
  const close = () => {
    if (!busy && (!dirty || confirm('放弃尚未保存的连接设置？'))) onClose();
  };
  return (
    <Modal title="云 GPU 连接设置" wide onClose={close}>
      <p className="muted">仙宫云 · 实例 {service.cloud?.instanceId}</p>
      <Field label="连接名称">
        <Input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
      </Field>
      <Field label="ComfyUI 访问地址">
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={busy}
          placeholder="https://…"
        />
      </Field>
      <HeaderEditor headers={headers} onChange={setHeaders} />
      <div className="modal-actions">
        <Button disabled={busy} onClick={close}>
          取消
        </Button>
        <Button
          primary
          disabled={busy || !name.trim() || !url.trim()}
          onClick={() =>
            onSave({
              serviceId: service.id,
              revision: service.revision,
              name,
              baseUrl: url,
              headers,
            })
          }
        >
          保存连接
        </Button>
      </div>
    </Modal>
  );
}
