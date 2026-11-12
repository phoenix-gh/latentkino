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

export function RunningHubPanel() {
  const [settings, setSettings] = useState<RunningHubSettings | null>();
  const [status, setStatus] = useState<RunningHubStatus>();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');

  async function load() {
    const saved = await unwrap(window.studio.cloud.runningHubSettings());
    setSettings(saved);
    if (saved) setStatus(await unwrap(window.studio.cloud.runningHubStatus()));
  }

  useEffect(() => {
    let live = true;
    const refresh = () =>
      load().catch((error) => {
        if (live) setNotice(String(error));
      });
    void refresh();
    const timer = setInterval(() => void refresh(), STATUS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  async function save(input: Parameters<RunningHubService['save']>[0]) {
    await unwrap(window.studio.cloud.saveRunningHub(input));
    setEditing(false);
    setNotice('RunningHub 设置已保存');
    await load();
  }

  return (
    <>
      <NoticeToast message={notice} />
      <section className="cloud-platform" aria-label="RunningHub 平台">
        <div className="cloud-platform-identity">
          <Cloud size={20} />
          <div>
            <strong>RunningHub</strong>
            <p className="muted">{statusText(settings, status)}</p>
          </div>
        </div>
        <Button small aria-label="RunningHub 设置" onClick={() => setEditing(true)}>
          <Settings2 size={15} />
          设置
        </Button>
      </section>
      {editing && (
        <RunningHubSettingsEditor
          settings={settings ?? undefined}
          onClose={() => setEditing(false)}
          onSave={save}
        />
      )}
    </>
  );
}

/** 卡片副标题：未配置、读取失败或账户与队列摘要。 */
function statusText(settings?: RunningHubSettings | null, status?: RunningHubStatus) {
  if (settings === undefined) return '正在读取…';
  if (!settings) return '未配置 API Key · 按任务排队计费，无需开机';
  const instance =
    RUNNINGHUB_INSTANCE_TYPES.find((item) => item.value === settings.instanceType)?.label ??
    settings.instanceType;
  if (!status || !status.configured) return `已配置 · ${instance}`;
  if (status.error) return `已配置 · ${instance} · ${status.error}`;
  const parts = [`已配置 · ${instance}`];
  if (status.queue) {
    parts.push(KEY_TYPE_LABELS[status.queue.apiKeyType] ?? status.queue.apiKeyType);
    parts.push(`并发 ${status.queue.concurrentLimit}`);
    parts.push(`运行 ${status.queue.runningCount} / 排队 ${status.queue.queuedCount}`);
  }
  if (status.account?.remainCoins !== undefined) parts.push(`RH 币 ${status.account.remainCoins}`);
  if (status.account?.remainMoney)
    parts.push(`余额 ${status.account.remainMoney}${status.account.currency ?? ''}`);
  return parts.join(' · ');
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
    <Modal title="RunningHub 设置" onClose={onClose}>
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
          <Button onClick={onClose}>取消</Button>
          <Button primary type="submit" disabled={saving}>
            {saving ? '正在验证并保存…' : '保存设置'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
