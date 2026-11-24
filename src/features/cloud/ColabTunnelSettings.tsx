import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useState } from 'react';
import { Cable, Copy, ExternalLink } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { Button, copyText } from '../../renderer/ui';
import { defaultColabTunnelPort, isColabTunnelPort } from '../../shared/colab-tunnel';

type Props = {
  port: number | null;
  url?: string;
  busy: boolean;
  canConnect: boolean;
  onSave: (port: number | null) => Promise<void>;
  onConnect: () => Promise<void>;
  onOpen: () => Promise<void>;
  notify: (message: string) => void;
};

export function ColabTunnelSettings({
  port,
  url,
  busy,
  canConnect,
  onSave,
  onConnect,
  onOpen,
  notify,
}: Props) {
  const savedValue = port?.toString() ?? '';
  const [draft, setDraft] = useState(savedValue);
  const changed = savedValue !== draft;
  useEffect(() => setDraft(savedValue), [savedValue]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!changed) {
      if (canConnect) await onConnect();
      return;
    }
    const value = draft.trim();
    const nextPort = value ? Number(value) : null;
    if (value && (!/^\d+$/.test(value) || !isColabTunnelPort(nextPort))) {
      notify(uiText('请输入 1 到 65535 之间的整数端口，或留空使用自动分配。'));
      return;
    }
    setDraft(nextPort?.toString() ?? '');
    await onSave(nextPort);
  }

  async function copyAddress() {
    if (!url) return;
    try {
      await copyText(url);
      notify(uiText('隧道地址已复制'));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <section className="colab-tunnel">
      <Cable aria-hidden="true" />
      <div className="colab-tunnel-body">
        <div className="colab-tunnel-heading">
          <h4>{uiText('本地隧道')}</h4>
          <span className="colab-phase" data-running={!!url}>
            {url ? uiText('已连接') : uiText('未连接')}
          </span>
        </div>
        <form className="colab-port-form" onSubmit={submit}>
          <label htmlFor="colab-tunnel-port">{uiText('监听端口')}</label>
          <Input
            id="colab-tunnel-port"
            inputMode="numeric"
            autoComplete="off"
            value={draft}
            placeholder={uiText('自动 · {0}', defaultColabTunnelPort)}
            title={uiText('留空自动分配，或输入固定端口')}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            small
            primary={changed || !url}
            type="submit"
            disabled={busy || (!changed && !canConnect)}
          >
            {changed
              ? url
                ? uiText('应用端口')
                : uiText('保存端口')
              : url
                ? uiText('重新连接')
                : uiText('连接隧道')}
          </Button>
        </form>
        {url && (
          <div className="colab-tunnel-address">
            <span>{uiText('访问地址')}</span>
            <button
              type="button"
              className="colab-tunnel-link"
              onClick={onOpen}
              title={uiText('打开 Colab ComfyUI')}
            >
              {url}
              <ExternalLink size={13} />
            </button>
            <Button
              small
              className="text-button"
              aria-label={uiText('复制隧道地址')}
              title={uiText('复制隧道地址')}
              onClick={copyAddress}
            >
              <Copy size={14} />
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
