import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { confirmAction, registerUnsavedChanges } from '../../renderer/dialogs';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { NoticeToast } from '../../renderer/NoticeToast';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
} from '../../components/ui/dropdown-menu';
import { Button as MenuButton } from '../../components/ui/button';
import { RemoveComfyConnectionDialog } from '../settings/RemoveComfyConnectionDialog';
import { HeaderEditor } from '../settings/ProviderEditor';
import { CloudPowerButton } from './CloudPowerButton';
import { CloudSessionFacts, CloudSessionHistory } from './CloudSessionStats';
import { ColabPanel } from './ColabPanel';
import { RunningHubPanel } from './RunningHubPanel';
import React, { useEffect, useState, useRef } from 'react';
import {
  ChevronDown,
  Cloud,
  Plus,
  RefreshCw,
  ExternalLink,
  Clock,
  Settings2,
  Ellipsis,
} from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, Modal, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import type { Settings, ComfyService } from '../../shared/domain';
import { defaultPluginRepos, type SourceTab } from '../../shared/colab-library';
import {
  INSTANCE_STATUS,
  cloudKey,
  isBootRetryActive,
  type CloudAccount,
  type CloudInstance,
} from './types';
import type { CloudService } from './service';
type CloudData = ReturnType<CloudService['list']>;
type CloudEditor = 'xiangong-account' | 'xiangong-instance' | 'colab' | 'runninghub';
export function CloudGpuPage({
  settings,
  onComfy,
  ...view
}: ViewProps & { settings: Settings; onComfy: (tab: SourceTab | 'workflow') => void }) {
  const [data, setData] = useState<CloudData>();
  const [editor, setEditor] = useState<CloudEditor>();
  const [hasColab, setHasColab] = useState<boolean>();
  const [hasRunningHub, setHasRunningHub] = useState<boolean>();
  const [refreshRequest, setRefreshRequest] = useState(0);
  const [detail, setDetail] = useState<string>();
  const [notice, setNotice] = useState('');
  const [shutdownChoice, setShutdownChoice] = useState<{ serviceId: string; release: boolean }>();
  const [cancelTasks, setCancelTasks] = useState(false);
  const chooseShutdown = (serviceId: string, release: boolean) => {
    setCancelTasks(false);
    setShutdownChoice({ serviceId, release });
  };
  const [editingConnection, setEditingConnection] = useState<ComfyService>();
  const [removingConnection, setRemovingConnection] = useState<ComfyService>();
  const load = async () => setData(await unwrap(window.studio.cloud.list()));
  useEffect(() => {
    let live = true;
    let running = false;
    const refresh = async (remote = false) => {
      if (running) return;
      running = true;
      try {
        const saved = await unwrap(window.studio.cloud.list());
        if (live) setData(saved);
        if (remote && saved.services.some((service) => service.enabled)) {
          await Promise.allSettled(
            saved.services
              .filter((s) => s.enabled)
              .map((s) => unwrap(window.studio.cloud.refresh({ serviceId: s.id }))),
          );
          const updated = await unwrap(window.studio.cloud.list());
          if (live) setData(updated);
        }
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
      setRefreshRequest((previous) => previous + 1);
      const results = await Promise.allSettled(
        (data?.services ?? [])
          .filter((s) => s.enabled)
          .map((s) => unwrap(window.studio.cloud.refresh({ serviceId: s.id }))),
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed) throw Error(uiText('{0} 个连接未能刷新，请查看实例卡片。', failed));
    });
  const selected = data?.services.find((s) => s.id === detail);
  const runtime = selected?.cloud
    ? data?.runtimes.find((r) => r.id === cloudKey(selected.cloud!))
    : undefined;
  function connectionAction(service?: ComfyService) {
    return service ? (
      <Button small disabled={view.busy} onClick={() => setRemovingConnection(service)}>
        {uiText('移除 ComfyUI 连接')}
      </Button>
    ) : null;
  }
  const empty = data?.services.length === 0 && hasColab === false && hasRunningHub === false;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{uiText('云 GPU')}</h1>
          <p>{uiText('管理仙宫云、Google Colab 运行时与 RunningHub 连接。')}</p>
        </div>
        <div className="row">
          <Button disabled={view.busy} onClick={refreshAll}>
            <RefreshCw size={16} />
            {uiText('刷新')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<MenuButton />}>
              <Plus />
              {uiText('添加实例')}
              <ChevronDown />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!data}
                onSelect={() =>
                  setEditor(data?.platform.account ? 'xiangong-instance' : 'xiangong-account')
                }
              >
                {uiText('仙宫云')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setEditor('colab')}>Google Colab</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setEditor('runninghub')}>
                RunningHub
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <NoticeToast message={notice} />
      {removingConnection && (
        <RemoveComfyConnectionDialog
          {...view}
          refresh={async () => {
            await load();
            await view.refresh();
          }}
          service={removingConnection}
          onClose={() => setRemovingConnection(undefined)}
          onNotice={setNotice}
        />
      )}
      <div className="cloud-grid" role="region" aria-label={uiText('已配置的云实例')}>
        <RunningHubPanel
          removeConnection={connectionAction(
            settings.services.find((service) => service.runningHub),
          )}
          editing={editor === 'runninghub'}
          onEdit={() => setEditor('runninghub')}
          onClose={() => setEditor(undefined)}
          onConfiguredChange={setHasRunningHub}
          refreshRequest={refreshRequest}
        />
        <ColabPanel
          removeConnection={connectionAction(settings.services.find((service) => service.colab))}
          settingsOpen={editor === 'colab'}
          onEdit={() => setEditor('colab')}
          onClose={() => setEditor(undefined)}
          onConfiguredChange={setHasColab}
          refreshRequest={refreshRequest}
          pluginSources={settings.pluginSources ?? defaultPluginRepos}
          onSources={onComfy}
          registeredModels={settings.registeredModels ?? []}
          refreshSettings={view.refresh}
        />
        {data?.services.map((service) => {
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
                ? uiText('等待 GPU')
                : uiText('尝试开机')
              : state?.error
                ? uiText('状态待确认')
                : (INSTANCE_STATUS[state?.instance?.status ?? ''] ?? uiText('尚未读取'));
          return (
            <section
              className="panel cloud-card"
              key={service.id}
              aria-label={uiText('云实例：{0}', service.name)}
            >
              <div className="section-heading">
                <div>
                  <h2>
                    <Cloud size={20} />
                    {service.name}
                  </h2>
                  <p className="muted">
                    {uiText(
                      '仙宫云 · {0}',
                      data.accounts.find((a) => a.id === binding.accountId)?.name,
                    )}
                  </p>
                </div>
                <Button small disabled={view.busy} onClick={() => setEditingConnection(service)}>
                  <Settings2 size={15} />
                  {uiText('连接设置')}
                </Button>
              </div>
              <div>
                <dl className="cloud-facts">
                  <div>
                    <dt>{uiText('实例')}</dt>
                    <dd>
                      {status}
                      {pending && uiText(' · 操作待完成')}
                    </dd>
                  </div>
                  <div>
                    <dt>ComfyUI</dt>
                    <dd>
                      {health?.ready
                        ? uiText('已就绪')
                        : (health?.message ?? uiText('尚未检查连接'))}
                    </dd>
                  </div>
                  <div>
                    <dt>GPU</dt>
                    <dd>{state?.instance?.gpuModel ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>{uiText('当前任务')}</dt>
                    <dd>{uiText('{0} 个', jobs.length)}</dd>
                  </div>
                  {state?.instance?.pricePerHour !== undefined && (
                    <div>
                      <dt>{uiText('平台小时价格')}</dt>
                      <dd>¥{state.instance.pricePerHour}</dd>
                    </div>
                  )}
                  <CloudSessionFacts
                    session={data.sessions?.find((item) => item.targetKey === cloudKey(binding))}
                  />
                </dl>
                {(settings.activeComfyServiceId === service.id ||
                  binding.autoShutdown ||
                  state?.shutdownRequested) && (
                  <div className="cloud-active-options">
                    {settings.activeComfyServiceId === service.id && (
                      <span>{uiText('默认执行')}</span>
                    )}
                    {binding.autoShutdown && <span>{uiText('自动关机')}</span>}
                    {state?.shutdownRequested && (
                      <span>
                        <Clock size={12} />
                        {uiText('本次完成后关机')}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <footer className="cloud-card-footer">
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
                    action(() => unwrap(window.studio.cloud.cancelBoot({ serviceId: service.id })))
                  }
                />
                <Button
                  disabled={view.busy}
                  onClick={() =>
                    action(() => unwrap(window.studio.cloud.openComfy({ serviceId: service.id })))
                  }
                >
                  <ExternalLink size={15} />
                  {uiText('打开 ComfyUI')}
                </Button>
                <Button
                  disabled={view.busy || pending}
                  title={uiText('关机并释放 GPU')}
                  aria-label={uiText('关机并释放 GPU')}
                  onClick={() => chooseShutdown(service.id, true)}
                >
                  {uiText('关机')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    disabled={view.busy}
                    render={
                      <MenuButton variant="ghost" size="icon" aria-label={uiText('更多实例操作')} />
                    }
                  >
                    <Ellipsis size={18} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="cloud-more-menu">
                    <DropdownMenuItem
                      onSelect={() =>
                        void action(() =>
                          unwrap(window.studio.cloud.refresh({ serviceId: service.id })),
                        )
                      }
                    >
                      {uiText('测试连接')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setRemovingConnection(service)}>
                      {uiText('移除 ComfyUI 连接')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setDetail(service.id)}>
                      {uiText('实例详情')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onComfy('workflow')}>
                      {uiText('工作流设置')}
                    </DropdownMenuItem>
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
                      {uiText('默认执行位置')}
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
                      {uiText('任务结束后自动关机')}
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
                      {uiText('本次完成后关机')}
                    </DropdownMenuCheckboxItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </footer>
            </section>
          );
        })}
      </div>
      {empty && (
        <Empty
          title={uiText('暂无云实例')}
          description={uiText('点击右上角「添加实例」，选择要连接的平台。')}
        />
      )}
      {!!data?.services.length && (
        <p className="muted cloud-footnote">
          {uiText(
            '完成后关机需要应用保持运行。开关机命令需等待平台执行；关机释放 GPU 后，磁盘存储仍可能计费。',
          )}
        </p>
      )}
      {shutdownChoice && (
        <Modal
          title={uiText('关闭云实例')}
          onClose={() => {
            if (!view.busy) setShutdownChoice(undefined);
          }}
        >
          <p>
            {data?.services.find((s) => s.id === shutdownChoice.serviceId)?.name} ·{' '}
            {shutdownChoice.release ? uiText('关机并释放 GPU') : uiText('关机并保留 GPU')}
          </p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={cancelTasks}
              disabled={view.busy}
              onChange={(e) => setCancelTasks(e.target.checked)}
            />
            {uiText('取消此实例所有任务')}
          </label>
          <p className="muted">
            {cancelTasks
              ? uiText(
                  '将取消此实例的本地待提交任务、清空 ComfyUI 队列并中断正在运行的任务，包括其他入口提交的任务。已保存的结果会保留。',
                )
              : uiText('只有本地任务和 ComfyUI 队列均已空闲时才关机。')}
          </p>
          <p className="muted">
            {shutdownChoice.release
              ? uiText('释放 GPU 后，磁盘存储仍可能计费。')
              : uiText('保留 GPU 仍可能继续计费。')}
          </p>
          <div className="modal-actions">
            <Button disabled={view.busy} onClick={() => setShutdownChoice(undefined)}>
              {uiText('返回')}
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
                  ? uiText('正在取消任务并关机…')
                  : uiText('正在关机…')
                : cancelTasks
                  ? uiText('取消所有任务并关机')
                  : uiText('确认关机')}
            </Button>
          </div>
        </Modal>
      )}
      {editor === 'xiangong-account' && (
        <PlatformSettingsEditor
          busy={view.busy}
          account={data?.platform.account}
          onClose={() => setEditor(data?.platform.account ? 'xiangong-instance' : undefined)}
          onSave={(input) =>
            action(async () => {
              await unwrap(window.studio.cloud.savePlatformSettings(input));
              setEditor('xiangong-instance');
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
      {editor === 'xiangong-instance' && data?.platform.account && (
        <ConnectionEditor
          account={data.platform.account}
          busy={view.busy}
          onEditAccount={() => setEditor('xiangong-account')}
          onClose={() => setEditor(undefined)}
          onSave={(input) =>
            action(async () => {
              await unwrap(window.studio.cloud.connect(input));
              setEditor(undefined);
            })
          }
        />
      )}
      {selected && (
        <Modal title={uiText('云实例详情')} drawer onClose={() => setDetail(undefined)}>
          <h3>{selected.name}</h3>
          <p>{uiText('实例 ID：{0}', selected.cloud!.instanceId)}</p>
          <p className="cloud-url">ComfyUI：{selected.baseUrl}</p>
          <p className="muted">
            {uiText('此连接由云 GPU 配置管理，ComfyUI 模块中仅显示连接信息。')}
          </p>
          <Button
            disabled={view.busy || !!runtime?.operation}
            onClick={() => chooseShutdown(selected.id, false)}
          >
            {uiText('关机保留 GPU')}
          </Button>
          {runtime?.operation && (
            <>
              <p className="context-hint">
                {uiText('命令')}
                {runtime.operation.uncertain
                  ? uiText('结果待确认')
                  : uiText('已发送，等待状态更新')}
                {uiText('。若长时间没有变化，请先在仙宫云控制台核对。')}
              </p>
              <Button
                onClick={async () => {
                  if (
                    await confirmAction(
                      uiText(
                        '已在仙宫云控制台确认上一条命令未执行，清除待确认状态？之后可以重新操作。',
                      ),
                    )
                  )
                    return action(() =>
                      unwrap(window.studio.cloud.acknowledge({ serviceId: selected.id })),
                    );
                }}
              >
                {uiText('已核对，清除待确认命令')}
              </Button>
            </>
          )}
          <h3>{uiText('关联工作流')}</h3>
          {settings.workflows
            .filter(
              (workflow) =>
                resolveComfyServiceId(settings.activeComfyServiceId, workflow.serviceId) ===
                selected.id,
            )
            .map((w) => (
              <p key={w.id}>{w.name}</p>
            ))}
          <Button onClick={() => onComfy('workflow')}>{uiText('前往工作流设置')}</Button>
          <h3>{uiText('运行与消耗记录')}</h3>
          <CloudSessionHistory
            sessions={
              data?.sessions?.filter((item) => item.targetKey === cloudKey(selected.cloud!)) ?? []
            }
          />
          <h3>{uiText('操作记录')}</h3>
          {runtime?.events
            .slice()
            .reverse()
            .map((e, i) => (
              <p key={i}>
                <small>{new Date(e.at).toLocaleString(getInterfaceLanguage())}</small>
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
    return registerUnsavedChanges(() => dirty);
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
  const [name, setName] = useState(account?.name ?? '');
  const [token, setToken] = useState('');
  const [lookup, setLookup] = useState<{ state: 'loading' | 'failed' | 'found'; name?: string }>();
  const [retry, setRetry] = useState(0);
  const customName = useRef(!!account?.name && !['未设定昵称', '仙宫云'].includes(account.name)),
    currentToken = useRef('');
  useFormUnloadGuard(!!token || name !== (account?.name ?? ''));
  useEffect(() => {
    if (!token.trim() && !account) {
      setLookup(undefined);
      return;
    }
    let active = true;
    setLookup({ state: 'loading' });
    const timer = setTimeout(() => {
      void unwrap(window.studio.cloud.lookupAccountName({ id: account?.id, token }))
        .then((result) => {
          if (!active || currentToken.current !== token) return;
          if (!customName.current) setName(result.name);
          setLookup({ state: 'found', name: result.name });
        })
        .catch(() => {
          if (active && currentToken.current === token) setLookup({ state: 'failed' });
        });
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, account?.id, retry]);
  return (
    <Modal
      title={uiText('仙宫云设置')}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({ id: account?.id, revision: account?.revision, name, token });
        }}
      >
        <Field
          label={uiText('访问令牌')}
          hint={
            account
              ? uiText('留空使用已保存的令牌，填写后自动获取账号名称。')
              : uiText('填写后自动获取账号名称，令牌仅加密保存在本机。')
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
        <Field
          label={uiText('账号名称（可选）')}
          hint={uiText('自动读取仙宫云昵称，也可以手动修改。')}
        >
          <Input
            value={name}
            placeholder={uiText('自动获取账号名称')}
            onChange={(e) => {
              customName.current = !!e.target.value.trim();
              setName(e.target.value);
            }}
          />
        </Field>
        {lookup && (
          <p className="muted" role="status">
            {lookup.state === 'found'
              ? uiText('已获取平台昵称：{0}', lookup.name)
              : lookup.state === 'loading'
                ? uiText('正在获取账号名称…')
                : uiText('获取失败，请检查令牌后重试，或手动填写账号名称。')}
            {lookup.state === 'failed' && (
              <Button small onClick={() => setRetry((n) => n + 1)}>
                {uiText('重新获取')}
              </Button>
            )}
          </p>
        )}
        <div className="modal-actions">
          <Button onClick={onClose} disabled={busy}>
            {uiText('取消')}
          </Button>
          <Button primary type="submit" disabled={busy}>
            {busy ? uiText('正在保存…') : uiText('保存设置')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionEditor({
  account,
  busy,
  onEditAccount,
  onClose,
  onSave,
}: {
  account: CloudAccount;
  busy: boolean;
  onEditAccount: () => void;
  onClose: () => void;
  onSave: (input: Parameters<CloudService['connect']>[0]) => Promise<void>;
}) {
  const [instances, setInstances] = useState<CloudInstance[]>([]);
  const [instanceId, setInstanceId] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const selected = instances.find((instance) => instance.id === instanceId);
  const dirty = name !== (selected?.gpuModel ?? '') || url !== (selected?.webUrl ?? '') || !!auth;
  useFormUnloadGuard(dirty);
  useEffect(() => {
    let live = true;
    setInstances([]);
    setInstanceId('');
    setName('');
    setUrl('');
    setAuth('');
    setLoading(true);
    setError('');
    void unwrap(window.studio.cloud.instances({ accountId: account.id }))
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
  }, [account.id]);
  async function editAccount() {
    if (!dirty || (await confirmAction(uiText('放弃尚未保存的连接设置并编辑仙宫云账号？'))))
      onEditAccount();
  }
  return (
    <Modal
      title={uiText('连接已有仙宫云实例')}
      onClose={() => {
        if (!busy) onClose();
      }}
      headerActions={
        <Button small disabled={busy} aria-label={uiText('仙宫云设置')} onClick={editAccount}>
          <Settings2 size={15} />
          {account.name}
        </Button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSave({
            accountId: account.id,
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
        <Field label={uiText('已有实例')}>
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
            <option value="">{loading ? uiText('正在读取…') : uiText('请选择实例')}</option>
            {instances.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} · {uiText(INSTANCE_STATUS[i.status]) ?? i.status}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {error && <p className="inline-error">{error}</p>}
        {!loading && !error && !instances.length && <p>{uiText('此账号暂无已有实例。')}</p>}
        <Field label={uiText('连接名称')} hint={uiText('选择实例后自动使用 GPU 型号，可修改。')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field
          label={uiText('ComfyUI 访问地址')}
          hint={uiText('自动使用实例的 ComfyUI 地址；平台未提供时可手动填写。')}
        >
          <Input
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
        </Field>
        <Field
          label={uiText('ComfyUI Authorization（可选）')}
          hint={uiText('与仙宫云访问令牌分别保存。保存后可在云 GPU 的连接设置中管理请求头。')}
        >
          <Input
            type="password"
            autoComplete="off"
            value={auth}
            onChange={(e) => setAuth(e.target.value)}
          />
        </Field>
        <div className="modal-actions">
          <Button onClick={onClose} disabled={busy}>
            {uiText('取消')}
          </Button>
          <Button
            primary
            type="submit"
            disabled={busy || loading || !instanceId || !name.trim() || !url.trim()}
          >
            {uiText('保存连接')}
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
  const close = async () => {
    if (!busy && (!dirty || (await confirmAction(uiText('放弃尚未保存的连接设置？'))))) onClose();
  };
  return (
    <Modal title={uiText('云 GPU 连接设置')} wide onClose={close}>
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
      <HeaderEditor headers={headers} onChange={setHeaders} />
      <div className="modal-actions">
        <Button disabled={busy} onClick={close}>
          {uiText('取消')}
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
          {uiText('保存连接')}
        </Button>
      </div>
    </Modal>
  );
}
