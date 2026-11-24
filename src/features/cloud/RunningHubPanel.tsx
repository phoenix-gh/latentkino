/**
 * 云 GPU 页面中的 RunningHub 平台卡片：显示 Key 类型、并发、排队和余额，
 * 并提供 API Key 与显存档位的设置。工作流在工作流管理中按 RunningHub 工作流 ID 获取。
 * 平台按任务计费，没有开关机操作。
 */
import React, { useEffect, useState } from 'react';
import { Cloud, Settings2 } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Button, Field, Modal, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { registerUnsavedChanges } from '../../renderer/dialogs';
import { RUNNINGHUB_INSTANCE_TYPES, type RunningHubInstanceType } from './runninghub-types';
import type { RunningHubService, RunningHubSettings } from './runninghub-service';

type RunningHubStatus = Awaited<ReturnType<RunningHubService['status']>>;

const KEY_TYPE_LABELS: Record<string, string> = {
  EXCLUSIVE: '独占',
  SHARED: '共享',
  NORMAL: '消费级',
};
/** 平台余额和队列变化不快，30 秒刷新一次即可。 */
const STATUS_REFRESH_MS = 30000;

export function RunningHubPanel({
  editing,
  onEdit,
  onClose,
  onConfiguredChange,
  removeConnection,
  refreshRequest,
}: {
  editing: boolean;
  onEdit: () => void;
  onClose: () => void;
  removeConnection: React.ReactNode;
  onConfiguredChange: (configured: boolean) => void;
  refreshRequest: number;
}) {
  const [settings, setSettings] = useState<RunningHubSettings | null>();
  const [status, setStatus] = useState<RunningHubStatus>();
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const saved = await unwrap(window.studio.cloud.runningHubSettings());
        if (!live) return;
        setSettings(saved);
        onConfiguredChange(!!saved?.hasKey);
      } catch (error) {
        if (live) setNotice(String(error));
      }
    }
    void refresh();
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'cloud.updated') void refresh();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [refreshRequest, onConfiguredChange]);

  useEffect(() => {
    if (!settings?.hasKey) return;
    let live = true;
    async function refresh() {
      try {
        const latest = await unwrap(window.studio.cloud.runningHubStatus());
        if (live) setStatus(latest);
      } catch (error) {
        if (live) setNotice(String(error));
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), STATUS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [settings?.hasKey, settings?.revision, refreshRequest]);

  async function save(input: Parameters<RunningHubService['save']>[0]) {
    const saved = await unwrap(window.studio.cloud.saveRunningHub(input));
    setSettings(saved);
    onConfiguredChange(saved.hasKey);
    onClose();
    setNotice('RunningHub 设置已保存');
  }

  return (
    <>
      <NoticeToast message={notice} />
      {settings?.hasKey && (
        <section className="panel cloud-card" aria-label="RunningHub 平台">
          <div className="section-heading">
            <div>
              <h2>
                <Cloud size={20} />
                RunningHub
              </h2>
              <p className="muted">按任务计费</p>
            </div>
            <Button small aria-label="RunningHub 设置" onClick={onEdit}>
              <Settings2 size={15} />
              设置
            </Button>
          </div>
          <dl className="cloud-facts">
            <div>
              <dt>显存档位</dt>
              <dd>
                {RUNNINGHUB_INSTANCE_TYPES.find((item) => item.value === settings.instanceType)
                  ?.label ?? settings.instanceType}
              </dd>
            </div>
            {status?.configured && status.queue && (
              <>
                <div>
                  <dt>Key 类型</dt>
                  <dd>{KEY_TYPE_LABELS[status.queue.apiKeyType] ?? status.queue.apiKeyType}</dd>
                </div>
                <div>
                  <dt>并发上限</dt>
                  <dd>{status.queue.concurrentLimit}</dd>
                </div>
              </>
            )}
            {status?.configured && status.account?.remainCoins !== undefined && (
              <div>
                <dt>RH 币</dt>
                <dd>{status.account.remainCoins}</dd>
              </div>
            )}
            {status?.configured && status.account?.remainMoney && (
              <div>
                <dt>余额</dt>
                <dd>
                  {status.account.remainMoney}
                  {status.account.currency}
                </dd>
              </div>
            )}
          </dl>
          {removeConnection}
          {status?.configured && (status.queue || status.error) && (
            <footer className="cloud-card-footer">
              {status.queue && (
                <dl className="cloud-facts cloud-queue">
                  <div>
                    <dt>任务</dt>
                    <dd>
                      运行 {status.queue.runningCount} / 排队 {status.queue.queuedCount}
                    </dd>
                  </div>
                </dl>
              )}
              {status.error && <p className="muted">{status.error}</p>}
            </footer>
          )}
        </section>
      )}
      {editing && settings !== undefined && (
        <RunningHubSettingsEditor
          settings={settings ?? undefined}
          onClose={onClose}
          onSave={save}
        />
      )}
    </>
  );
}

function RunningHubSettingsEditor({
  settings,
  onClose,
  onSave,
}: {
  settings?: RunningHubSettings;
  onClose: () => void;
  onSave: (input: Parameters<RunningHubService['save']>[0]) => Promise<void>;
}) {
  const [apiKey, setApiKey] = useState('');
  const [instanceType, setInstanceType] = useState<RunningHubInstanceType>(
    settings?.instanceType ?? 'default',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = !!apiKey || instanceType !== (settings?.instanceType ?? 'default');

  useEffect(() => registerUnsavedChanges(() => dirty), [dirty]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave({ revision: settings?.revision, apiKey, instanceType });
    } catch (saveError) {
      setError(String(saveError));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="RunningHub 设置"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form onSubmit={submit}>
        <Field
          label="API Key"
          hint={
            settings?.hasKey
              ? '留空使用已保存的 Key；保存时会用账户接口验证。'
              : '在 RunningHub 的 API Key 页面获取，仅加密保存在本机。'
          }
        >
          <Input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            required={!settings?.hasKey}
          />
        </Field>
        <Field label="显存档位" hint="每个任务按所选档位排队计费；视频工作流通常需要 48G 以上。">
          <NativeSelect
            aria-label="显存档位"
            value={instanceType}
            onChange={(event) => setInstanceType(event.target.value as RunningHubInstanceType)}
          >
            {RUNNINGHUB_INSTANCE_TYPES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {error && (
          <p className="muted" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <Button onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button primary type="submit" disabled={saving}>
            {saving ? '正在验证并保存…' : '保存设置'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
