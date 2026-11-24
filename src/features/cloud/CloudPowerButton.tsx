import { uiText } from '../../renderer/i18n/text';
import React, { useState } from 'react';
import { Power, ChevronDown, LoaderCircle, Check, Square } from 'lucide-react';
import { Button } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../../components/ui/dropdown-menu';
import { isBootRetryActive, type CloudRuntime } from './types';
export function CloudPowerButton({
  state,
  busy,
  onBoot,
  onCancel,
}: {
  state?: CloudRuntime;
  busy: boolean;
  onBoot: (advanced: boolean) => Promise<unknown>;
  onCancel: () => Promise<unknown>;
}) {
  const [submitting, setSubmitting] = useState(false),
    retrying = isBootRetryActive(state),
    running = state?.instance?.status === 'running',
    starting = state?.operation?.kind === 'boot' || state?.instance?.status === 'booting',
    working = submitting || retrying || starting;
  const blocked = busy || working || running || !!state?.operation;
  const label = retrying
    ? state?.bootRetry?.status === 'waiting'
      ? uiText('等待 GPU · 已试 {0} 次', state.bootRetry.attempts)
      : uiText('正在尝试开机…')
    : starting
      ? state?.operation?.uncertain && state.error
        ? uiText('开机待确认')
        : uiText('开机中…')
      : submitting
        ? uiText('正在开机…')
        : running
          ? uiText('运行中')
          : uiText('开机');
  const boot = async (advanced: boolean) => {
    if (blocked) return;
    setSubmitting(true);
    try {
      await onBoot(advanced);
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <div
      className="cloud-power"
      role="group"
      aria-label={uiText('开机控制')}
      data-working={working || undefined}
    >
      <Button
        type="button"
        className="button cloud-power-main"
        disabled={blocked}
        onClick={() => void boot(false)}
        title={retrying ? uiText('无 GPU 时每 3 秒重试，可从右侧菜单取消') : uiText(label)}
      >
        {working ? (
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
        ) : running ? (
          <Check size={15} aria-hidden="true" />
        ) : (
          <Power size={15} aria-hidden="true" />
        )}
        <span aria-live="polite">{uiText(label)}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={busy && !retrying}
          render={
            <Button
              type="button"
              className="button cloud-power-menu"
              aria-label={uiText('开机选项')}
            />
          }
        >
          <ChevronDown size={14} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="cloud-power-options">
          <DropdownMenuItem disabled={blocked} onSelect={() => void boot(false)}>
            <Power size={15} />
            <span>{uiText('普通开机')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={blocked} onSelect={() => void boot(true)}>
            <div>
              <span>{uiText('高级开机')}</span>
              <small>{uiText('无 GPU 时，每 3 秒自动重试')}</small>
            </div>
          </DropdownMenuItem>
          {retrying && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void onCancel()}>
                <Square size={14} />
                <span>{uiText('取消开机')}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
